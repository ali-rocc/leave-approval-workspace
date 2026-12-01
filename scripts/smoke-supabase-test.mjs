import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { connect, targetConnection, root } from "./supabase-test-config.mjs";

async function main() {
  const target = targetConnection();
  // Verify the running app's target BEFORE any API mutation. Output contains no credentials.
  execFileSync(
    "docker",
    [
      "exec",
      "leave-calendar-supabase-test-app-1",
      "node",
      "-e",
      `if(new URL(process.env.SUPABASE_DATABASE_URL).username!==${JSON.stringify("postgres." + target.ref)})process.exit(1)`,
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
  const name = `Supabase Verification ${Date.now()}`;
  let cookie = "",
    departmentCode = "",
    categoryCode = "";
  const results = { projectRef: target.ref };
  async function call(route, method = "GET", body) {
    return fetch(origin + route, {
      method,
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        ...(cookie ? { Cookie: cookie } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }
  async function preservedRecords() {
    const result = {};
    for (const table of [
      "employees",
      "employee_department_memberships",
      "leave_requests",
      "annual_leave_accounts",
      "annual_leave_ledger",
      "excuse_balance_accounts",
      "excuse_balance_ledger",
    ]) {
      const [row] = await sql.unsafe(
        `select count(*)::text as count, md5(coalesce(string_agg(md5(to_jsonb(t)::text), '' order by md5(to_jsonb(t)::text)),'')) as checksum from public.${table} t`,
      );
      result[table] = row;
    }
    return result;
  }
  async function cleanup() {
    if (categoryCode) {
      const rows =
        await sql`delete from public.leave_categories c where c.code=${categoryCode} and c.name=${name}
        and not exists(select 1 from public.leave_requests r where r.leave_category_code=c.code) returning code`;
      assert.equal(
        rows.length,
        1,
        "The temporary category has dependencies and was retained.",
      );
      categoryCode = "";
    }
    if (departmentCode) {
      const rows =
        await sql`delete from public.departments d where d.code=${departmentCode} and d.name=${name}
        and not exists(select 1 from public.employees e where e.department_code=d.code)
        and not exists(select 1 from public.employee_department_memberships m where m.department_code=d.code)
        and not exists(select 1 from public.leave_requests r where r.department_code=d.code)
        and not exists(select 1 from public.department_manager_assignment_events a where a.department_code=d.code)
        and not exists(select 1 from public.department_manager_assignments a where a.department_code=d.code and a.manager_user_id is not null)
        returning code`;
      assert.equal(
        rows.length,
        1,
        "The temporary department has dependencies and was retained.",
      );
      departmentCode = "";
    }
  }
  try {
    const before = await preservedRecords();
    assert.equal((await call("/api/health")).status, 200);
    assert.equal((await call("/api/v1/departments", "POST", {})).status, 401);
    const login = await call("/api/v1/auth/login", "POST", {
      email: account.email,
      password: account.password,
    });
    assert.equal(login.status, 200, "Test Director login failed");
    cookie = login.headers.getSetCookie()[0]?.split(";")[0] ?? "";
    assert.ok(cookie);
    const departmentInput = {
      name,
      color: "#475569",
      warningAt: 1,
      maxAwayPerDay: 2,
    };
    const departmentResponse = await call(
      "/api/v1/departments",
      "POST",
      departmentInput,
    );
    assert.equal(departmentResponse.status, 201);
    departmentCode = (await departmentResponse.json()).data.department.code;
    assert.equal(
      (
        await sql`select code from public.departments where code=${departmentCode} and name=${name}`
      ).length,
      1,
    );
    assert.equal(
      (await call("/api/v1/departments", "POST", departmentInput)).status,
      409,
    );
    const categoryResponse = await call("/api/v1/leave-categories", "POST", {
      name,
      color: "#0d9488",
      maxAwayPerDay: 2,
      maxDaysPerRequest: 30,
    });
    assert.equal(categoryResponse.status, 201);
    categoryCode = (await categoryResponse.json()).data.category.code;
    assert.equal(
      (
        await sql`select code from public.leave_categories where code=${categoryCode} and name=${name}`
      ).length,
      1,
    );
    results.departmentCreation = results.categoryCreation = true;
    const settings = (await (await call("/api/v1/settings/calendar")).json())
      .data;
    assert.ok(settings.departments.some((d) => d.code === departmentCode));
    assert.ok(settings.categories.some((c) => c.code === categoryCode));
    const save = await call("/api/v1/settings/calendar", "PATCH", {
      general: settings.general,
      categories: settings.categories.filter((c) => c.code === categoryCode),
      departmentLimits: settings.departmentLimits
        .filter((d) => d.departmentCode === departmentCode)
        .map((d) => ({ ...d, warningAt: 2, maxAwayPerDay: 3 })),
      // Resubmitting existing doctor schedules increments their employees'
      // versions. This check changes only the temporary category/department.
      doctorSchedules: [],
    });
    assert.equal(save.status, 200);
    const [limits] =
      await sql`select warning_at,max_away_per_day from public.department_limits where department_code=${departmentCode}`;
    assert.deepEqual(limits, { warning_at: 2, max_away_per_day: 3 });
    results.settingsSave = true;
    const routing = (
      await (await call("/api/v1/settings/department-managers")).json()
    ).data;
    assert.ok(
      routing.assignments.some(
        (d) => d.departmentCode === departmentCode && d.manager === null,
      ),
    );
    results.supervisorRouting = true;
    const employees = (await (await call("/api/v1/employees")).json()).data;
    assert.ok(employees.departments.some((d) => d.code === departmentCode));
    results.employeeChoices = true;
    const registry = await call("/leave-registry");
    assert.equal(registry.status, 200);
    const html = await registry.text();
    assert.ok(
      html.includes(`value="${departmentCode}"`) &&
        html.includes(`value="${categoryCode}"`),
    );
    results.registryFilters = true;
    await cleanup();
    assert.deepEqual(await preservedRecords(), before);
    results.copiedEmployeesRequestsBalancesPreserved = true;
    results.sourceWrites = 0;
    fs.writeFileSync(
      path.join(root, ".local-development/supabase-test/smoke-report.json"),
      JSON.stringify(results, null, 2),
    );
    console.log(JSON.stringify(results, null, 2));
  } finally {
    try {
      await cleanup();
    } finally {
      if (cookie) await call("/api/v1/auth/logout", "POST", {});
      await sql.end({ timeout: 5 });
    }
  }
}

main().catch((error) => {
  console.error(
    error.name === "PostgresError"
      ? `Supabase test failed (PostgreSQL ${error.code}).`
      : error.message.replace(
          /postgres(?:ql)?:\/\/[^\s]+/gu,
          "[redacted connection]",
        ),
  );
  process.exitCode = 1;
});
