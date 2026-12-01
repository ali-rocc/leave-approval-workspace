import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { connect, targetConnection, root } from "./supabase-test-config.mjs";

async function main() {
  const target = targetConnection();
  execFileSync(
    "docker",
    [
      "exec",
      "leave-calendar-supabase-test-app-1",
      "node",
      "-e",
      `if(new URL(process.env.SUPABASE_DATABASE_URL).username!==${JSON.stringify("postgres." + target.ref)}||process.env.ENABLE_EMPLOYEE_DEPARTMENT_EDITING!=='true')process.exit(1)`,
    ],
    { stdio: "pipe" },
  );
  const account = JSON.parse(
    fs.readFileSync(
      path.join(root, ".local-development/supabase-test/test-login.json"),
      "utf8",
    ),
  );
  assert.equal(account.projectRef, target.ref);
  const sql = connect(target);
  const origin = "http://127.0.0.1:3001";
  const suffix = Date.now();
  const displayName = `Department Transfer Check ${suffix}`;
  const owned = new Map();
  let cookie = "";
  async function call(route, method = "GET", body) {
    return fetch(origin + route, {
      method,
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        ...(cookie ? { Cookie: cookie } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(60000),
    });
  }
  async function fingerprints() {
    return sql.begin("read only", async (tx) => {
      await tx`set local time zone 'UTC'`;
      const result = {};
      for (const table of [
        "employees",
        "employee_department_memberships",
        "leave_requests",
        "annual_leave_accounts",
        "annual_leave_ledger",
        "excuse_balance_accounts",
        "excuse_balance_ledger",
        "users",
      ]) {
        const [row] = await tx.unsafe(
          `select count(*)::text as count,md5(coalesce(string_agg(md5(to_jsonb(t)::text),'' order by md5(to_jsonb(t)::text)),'')) as checksum from public.${table} t`,
        );
        result[table] = row;
      }
      return result;
    });
  }
  async function balances(id) {
    const [row] = await sql`select
      (select md5(coalesce(string_agg(to_jsonb(a)::text,'' order by leave_year),'')) from public.annual_leave_accounts a where employee_id=${id}) as annual,
      (select md5(coalesce(string_agg(to_jsonb(a)::text,'' order by allowance_month),'')) from public.excuse_balance_accounts a where employee_id=${id}) as excuse`;
    return row;
  }
  async function removeOwned(id) {
    const email = owned.get(id);
    if (!email) return;
    await sql.begin(async (tx) => {
      const rows =
        await tx`select id from public.employees where id=${id} and email=${email} and display_name=${displayName} for update`;
      assert.equal(
        rows.length,
        1,
        "Temporary employee identity changed; retained for review.",
      );
      const [deps] = await tx`select
        exists(select 1 from public.leave_requests where employee_id=${id}) or
        exists(select 1 from public.annual_leave_ledger where employee_id=${id}) or
        exists(select 1 from public.excuse_balance_ledger where employee_id=${id}) as present`;
      assert.equal(
        deps.present,
        false,
        "Temporary employee has request/ledger history; retained.",
      );
      const departments =
        await tx`select department_code from public.employee_department_memberships where employee_id=${id}`;
      await tx`delete from public.annual_leave_accounts where employee_id=${id}`;
      await tx`delete from public.excuse_balance_accounts where employee_id=${id}`;
      await tx`delete from public.employees where id=${id}`;
      for (const { department_code } of departments)
        await tx`update public.department_limits set staff_count=(
        select count(*)::int from public.employee_department_memberships m join public.employees e on e.id=m.employee_id
        where m.department_code=${department_code} and e.is_active) where department_code=${department_code}`;
    });
    // Immutable audit events deliberately remain as a record of the test.
    owned.delete(id);
  }
  async function create(departmentCode, label) {
    const email = `department.check.${suffix}.${label}@example.test`;
    const response = await call("/api/v1/employees", "POST", {
      displayName,
      email,
      departmentCode,
      aliases: [],
    });
    assert.equal(response.status, 201, "Temporary employee creation failed");
    const employee = (await response.json()).data.employee;
    owned.set(employee.id, email);
    return employee;
  }
  try {
    const before = await fingerprints();
    const login = await call("/api/v1/auth/login", "POST", {
      email: account.email,
      password: account.password,
    });
    assert.equal(login.status, 200);
    cookie = login.headers.getSetCookie()[0]?.split(";")[0] ?? "";
    assert.ok(cookie);
    const directory = (await (await call("/api/v1/employees")).json()).data;
    assert.equal(directory.departmentEditingEnabled, true);
    for (const code of ["reception", "human_resource"])
      assert.ok(
        directory.departments.some((d) => d.code === code),
        `Missing ${code} department`,
      );
    const secondary = directory.departments.find(
      (d) => !["reception", "human_resource", "doctors"].includes(d.code),
    ).code;
    const employee = await create("reception", "primary");
    const collision = await create("human_resource", "collision");
    const route = `/api/v1/employees/${encodeURIComponent(employee.id)}`;
    assert.equal(
      (
        await call(route, "PATCH", {
          departmentCode: "human_resource",
          version: employee.version,
        })
      ).status,
      409,
    );
    await removeOwned(collision.id);
    await sql`insert into public.employee_department_memberships(employee_id,department_code) values (${employee.id},${secondary})`;
    const balanceBefore = await balances(employee.id);
    const movedResponse = await call(route, "PATCH", {
      departmentCode: "human_resource",
      version: employee.version,
    });
    assert.equal(movedResponse.status, 200, "Reception to HR transfer failed");
    const moved = (await movedResponse.json()).data.employee;
    assert.equal(moved.id, employee.id);
    assert.equal(moved.email, employee.email);
    assert.equal(moved.departmentCode, "human_resource");
    assert.deepEqual(
      [...moved.departmentCodes].sort(),
      ["human_resource", secondary].sort(),
    );
    assert.equal(moved.version, employee.version + 1);
    assert.deepEqual(await balances(employee.id), balanceBefore);
    const [counts] =
      await sql`select bool_and(l.staff_count=(select count(*)::int
      from public.employee_department_memberships m join public.employees e on e.id=m.employee_id
      where m.department_code=l.department_code and e.is_active)) as correct
      from public.department_limits l where l.department_code in ('reception','human_resource',${secondary})`;
    assert.equal(counts.correct, true);
    assert.equal(
      (
        await call(route, "PATCH", {
          departmentCode: "reception",
          version: employee.version,
        })
      ).status,
      409,
    );
    assert.equal(
      (
        await call(route, "PATCH", {
          departmentCode: "missing_test_department",
          version: moved.version,
        })
      ).status,
      422,
    );
    assert.equal(
      (
        await call(route, "PATCH", {
          departmentCode: "doctors",
          version: moved.version,
        })
      ).status,
      422,
    );
    const unchanged = await call(route, "PATCH", {
      departmentCode: "human_resource",
      version: moved.version,
    });
    assert.equal(unchanged.status, 200);
    assert.equal((await unchanged.json()).data.employee.version, moved.version);
    const [audit] =
      await sql`select before_snapshot,after_snapshot from public.employee_roster_actions where employee_id=${employee.id} and action='update'`;
    assert.equal(JSON.parse(audit.before_snapshot).departmentCode, "reception");
    assert.equal(
      JSON.parse(audit.after_snapshot).departmentCode,
      "human_resource",
    );
    const reread = (
      await (await call("/api/v1/employees")).json()
    ).data.employees.find((e) => e.id === employee.id);
    assert.equal(reread.departmentCode, "human_resource");
    await removeOwned(employee.id);
    assert.deepEqual(await fingerprints(), before);
    const report = {
      projectRef: target.ref,
      checkedAt: new Date().toISOString(),
      receptionToHr: true,
      secondaryMembershipPreserved: true,
      balancesPreserved: true,
      staffingCountsCorrect: true,
      auditRecorded: true,
      duplicatesAndStaleEditsRejected: true,
      invalidAndDoctorTransfersRejected: true,
      originalRecordsPreserved: true,
      temporaryEmployeesRemoved: true,
      immutableTestAuditRetained: true,
      sourceWrites: 0,
    };
    fs.writeFileSync(
      path.join(
        root,
        ".local-development/supabase-test/employee-department-report.json",
      ),
      JSON.stringify(report, null, 2),
    );
    console.log(JSON.stringify(report, null, 2));
  } finally {
    try {
      for (const id of [...owned.keys()]) await removeOwned(id);
    } finally {
      if (cookie) await call("/api/v1/auth/logout", "POST", {});
      await sql.end({ timeout: 5 });
    }
  }
}
main().catch((error) => {
  console.error(
    error.name === "PostgresError"
      ? `Transfer verification failed (PostgreSQL ${error.code}).`
      : error.message.replace(
          /postgres(?:ql)?:\/\/[^\s]+/gu,
          "[redacted connection]",
        ),
  );
  process.exitCode = 1;
});
