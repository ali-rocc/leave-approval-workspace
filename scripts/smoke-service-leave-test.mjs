import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { randomUUID, randomBytes, scryptSync } from "node:crypto";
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
      `if(new URL(process.env.SUPABASE_DATABASE_URL).username!==${JSON.stringify(`postgres.${target.ref}`)}||process.env.APP_BASE_URL!=='http://127.0.0.1:3001'||process.env.ENABLE_SERVICE_LEAVE!=='true'||process.env.N8N_NOTIFICATION_WEBHOOK_URL!=='http://n8n:5678/webhook/test-mailpit-notifications')process.exit(1)`,
    ],
    { stdio: "pipe" },
  );
  const sql = connect(target),
    origin = "http://127.0.0.1:3001";
  const account = JSON.parse(
    fs.readFileSync(
      path.join(root, ".local-development/supabase-test/test-login.json"),
      "utf8",
    ),
  );
  assert.equal(account.projectRef, target.ref);
  const fixtureKey = randomBytes(8).toString("hex"),
    employees = [],
    users = [],
    sessions = [];
  let cookie = "",
    before;
  const call = (
    route,
    method = "GET",
    body,
    auth = cookie,
    requestOrigin = origin,
  ) =>
    fetch(origin + route, {
      method,
      headers: {
        Origin: requestOrigin,
        "Content-Type": "application/json",
        ...(auth ? { Cookie: auth } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(60000),
    });
  async function data(response) {
    if (!response.ok) {
      const b = await response.json();
      throw new Error(
        `Test API ${response.status}: ${b.error?.message ?? "failed"}`,
      );
    }
    return (await response.json()).data;
  }
  async function login(user) {
    const response = await call(
      "/api/v1/auth/login",
      "POST",
      { email: user.email, password: user.password },
      "",
    );
    assert.equal(response.status, 200);
    const c = response.headers
      .getSetCookie()
      .map((v) => v.split(";")[0])
      .join("; ");
    sessions.push(c);
    return c;
  }
  async function fingerprint() {
    const state = {};
    for (const table of [
      "annual_leave_accounts",
      "annual_leave_ledger",
      "excuse_balance_accounts",
      "excuse_balance_ledger",
      "leave_requests",
    ]) {
      [state[table]] = await sql.unsafe(
        `select count(*)::int as count,md5(coalesce(string_agg(md5(to_jsonb(t)::text),'' order by md5(to_jsonb(t)::text)),'')) as checksum from public.${table} t ${table === "leave_requests" ? "" : "where not (employee_id=any($1::text[]))"}`,
        table === "leave_requests" ? [] : [employees],
      );
    }
    [state.employees] =
      await sql`select count(*)::int as count,md5(coalesce(string_agg(md5(to_jsonb(t)::text),'' order by id),'')) as checksum from public.employees t where not (id=any(${employees}::text[]))`;
    return state;
  }
  const addDays = (d, n) =>
    new Date(Date.parse(d + "T00:00:00Z") + n * 86400000)
      .toISOString()
      .slice(0, 10);
  const addYear = (d, n) => {
    const year = Number(d.slice(0, 4)) + n;
    const month = Number(d.slice(5, 7));
    const day = Math.min(
      Number(d.slice(8)),
      new Date(Date.UTC(year, month, 0)).getUTCDate(),
    );
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  };
  async function createEmployee(label) {
    const r = await data(
      await call("/api/v1/employees", "POST", {
        displayName: `TEST - ${label} ${fixtureKey}`,
        email: `${label.toLowerCase()}.${fixtureKey}@supabase-test.invalid`,
        departmentCode: "reception",
        aliases: [],
      }),
    );
    employees.push(r.employee.id);
    return r.employee;
  }
  async function archiveEmployee(employeeId) {
    const [row] =
      await sql`select version,is_active from public.employees where id=${employeeId}`;
    if (row?.is_active)
      await data(
        await call(`/api/v1/employees/${employeeId}`, "PATCH", {
          version: row.version,
          isActive: false,
        }),
      );
  }
  async function profile(id) {
    return data(await call(`/api/v1/service-leave/${id}`));
  }
  async function command(id, body, auth = cookie) {
    return data(await call(`/api/v1/service-leave/${id}`, "POST", body, auth));
  }
  const report = {
    fixtureKey,
    testProject: target.ref,
    testedAt: new Date().toISOString(),
    productionWrites: 0,
    externalEmailDelivery: false,
    browserClickThrough: false,
  };
  try {
    cookie = await login(account);
    const previousFixtures =
      await sql`select id from public.employees where email ~ '^(carryover|reminder)\\.[a-f0-9]{16}@supabase-test\\.invalid$' and display_name like 'TEST - %'`;
    for (const fixture of previousFixtures) await archiveEmployee(fixture.id);
    const previousUsers =
      await sql`select id from public.users where email ~ '^leave-hr\\.[a-f0-9]{16}@supabase-test\\.invalid$' and display_name='TEST - Leave HR'`;
    for (const fixture of previousUsers) {
      await sql`delete from public.auth_sessions where user_id=${fixture.id}`;
      await sql`update public.users set is_active=false where id=${fixture.id}`;
    }
    before = await fingerprint();
    fs.writeFileSync(
      path.join(
        root,
        ".local-development/supabase-test/service-leave-baseline.json",
      ),
      JSON.stringify(before, null, 2),
    );
    const role = "hr_manager",
      id = randomUUID(),
      password = randomBytes(24).toString("base64url"),
      email = `leave-hr.${fixtureKey}@supabase-test.invalid`,
      salt = randomBytes(16);
    const hash = scryptSync(password, salt, 64, {
      N: 16384,
      maxmem: 64 * 1024 * 1024,
      p: 1,
      r: 8,
    });
    users.push(id);
    await sql`insert into public.users(id,email,display_name,role,password_hash,password_salt,must_change_password,password_changed_at) values(${id},${email},'TEST - Leave HR',${role},${hash.toString("base64url")},${salt.toString("base64url")},false,now())`;
    const hrCookie = await login({ email, password });
    const first = await createEmployee("Carryover");
    const base = {
      commencement: "2020-03-15",
      contractStart: "2020-03-15",
      contractYears: 2,
      entitlement: 21,
      openingRemaining: [8, 21],
      employeeType: "existing",
      probationEnd: null,
      probationAllowance: 5,
      probationUsed: 0,
      note: "Synthetic HR reconciliation",
    };
    assert.equal(
      (
        await call(
          `/api/v1/service-leave/${first.id}`,
          "POST",
          { action: "preview", setup: base },
          "",
        )
      ).status,
      401,
    );
    assert.equal(
      (
        await call(
          `/api/v1/service-leave/${first.id}`,
          "POST",
          { action: "preview", setup: base },
          cookie,
          "https://untrusted.example",
        )
      ).status,
      403,
    );
    const preview = await command(
      first.id,
      { action: "preview", setup: base },
      hrCookie,
    );
    assert.equal((await profile(first.id)).profile, null);
    await command(
      first.id,
      {
        action: "activate",
        setup: { ...base, previewToken: preview.preview.token },
      },
      hrCookie,
    );
    let current = await profile(first.id);
    assert.deepEqual(
      current.periods.map((p) => p.available),
      [8, 21],
    );
    const carry = {
      action: "carryover",
      version: current.profile.version,
      periodId: current.periods[0].id,
      days: 5,
      note: "Synthetic five-day carryover",
    };
    await command(first.id, carry, hrCookie);
    assert.equal(
      (await call(`/api/v1/service-leave/${first.id}`, "POST", carry, hrCookie))
        .status,
      422,
    );
    current = await profile(first.id);
    assert.deepEqual(
      current.periods.map((p) => p.available),
      [3, 26],
    );
    await command(
      first.id,
      {
        action: "renew",
        version: current.profile.version,
        years: 1,
        entitlement: 21,
        note: "Synthetic signed renewal",
      },
      hrCookie,
    );
    current = await profile(first.id);
    assert.deepEqual(
      current.periods.map((p) => p.available),
      [3, 26, 21],
    );
    report.previewAndActivation = true;
    report.hrCarryoverAndRenewal = true;
    report.staleDecisionRejected = true;
    console.log(
      "Test HR setup, carryover, renewal and stale-decision checks passed.",
    );
    const second = await createEmployee("Reminder");
    const [clock] =
      await sql`select (now() at time zone 'Asia/Riyadh')::date::text as today`;
    const start = addYear(addDays(clock.today, 60), -1);
    const reminderSetup = {
      ...base,
      commencement: start,
      contractStart: start,
      contractYears: 1,
      openingRemaining: [8],
    };
    const reminderPreview = await command(
      second.id,
      { action: "preview", setup: reminderSetup },
      hrCookie,
    );
    await command(
      second.id,
      {
        action: "activate",
        setup: {
          ...reminderSetup,
          previewToken: reminderPreview.preview.token,
        },
      },
      hrCookie,
    );
    console.log("Test reminder fixture is ready; waiting for Mailpit capture.");
    const page = await call("/annual-leave");
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Employment.*leave years/);
    let captured = false;
    for (let n = 0; n < 20; n++) {
      const r = await fetch(
        "http://127.0.0.1:8026/api/v1/search?query=" +
          encodeURIComponent(`subject:${fixtureKey}`),
      );
      if (r.ok) {
        const body = await r.json();
        const messages = body.messages ?? body.Messages ?? [];
        for (const m of messages) {
          if (String(m.Subject ?? m.subject).includes("anniversary")) {
            captured = true;
            const addresses = m.To ?? m.to ?? [];
            assert.ok(
              addresses.every((a) =>
                String(a.Address ?? a.address ?? "").endsWith(
                  "@supabase-test.invalid",
                ),
              ),
            );
          }
        }
      }
      if (captured) break;
      await new Promise((resolve) => setTimeout(resolve, 3000));
    }
    assert.ok(
      captured,
      "Reminder must reach Mailpit through the deployed worker",
    );
    report.reminderCapturedInMailpit = true;
    const jobs =
      await sql`select event_key,status from public.notification_outbox where event_type='annual_leave_reminder' and service_period_id in(select id from public.service_leave_periods where employee_id=${second.id})`;
    assert.ok(jobs.length > 0);
    assert.equal(new Set(jobs.map((j) => j.event_key)).size, jobs.length);
    report.reminderJobs = jobs.length;
    const after = await fingerprint();
    report.dataComparison = { before, after };
    report.existingDataUnchanged =
      JSON.stringify(after) === JSON.stringify(before);
    if (!report.existingDataUnchanged)
      console.log(
        JSON.stringify({
          changedTables: Object.keys(before).filter(
            (k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]),
          ),
          before,
          after,
        }),
      );
    fs.writeFileSync(
      path.join(
        root,
        ".local-development/supabase-test/service-leave-report.json",
      ),
      JSON.stringify(report, null, 2),
    );
    assert.equal(report.existingDataUnchanged, true);
  } finally {
    for (const employeeId of employees) {
      // Synthetic profiles and immutable audit stay available for inspection; archive only fixtures.
      await archiveEmployee(employeeId);
    }
    for (const userId of users) {
      await sql`delete from public.auth_sessions where user_id=${userId}`;
      await sql`update public.users set is_active=false where id=${userId}`;
    }
    for (const session of sessions)
      await call("/api/v1/auth/logout", "POST", undefined, session).catch(
        () => {},
      );
    await sql.end({ timeout: 5 });
  }
  report.syntheticEmployeesArchived = true;
  fs.writeFileSync(
    path.join(
      root,
      ".local-development/supabase-test/service-leave-report.json",
    ),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report, null, 2));
}
main().catch((error) => {
  console.error(
    error.name === "PostgresError"
      ? `Test database check failed (${error.code}; constraint ${error.constraint_name ?? error.constraint ?? "unspecified"}; table ${error.table_name ?? error.table ?? "unspecified"}).`
      : error.message.replace(
          /postgres(?:ql)?:\/\/[^\s]+/gu,
          "[redacted connection]",
        ),
  );
  process.exitCode = 1;
});
