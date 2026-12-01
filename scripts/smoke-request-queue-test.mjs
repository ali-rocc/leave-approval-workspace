import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { randomBytes, randomUUID, scryptSync } from "node:crypto";
import { execFileSync } from "node:child_process";
import { connect, targetConnection, root } from "./supabase-test-config.mjs";

// Only synthetic requests are decided. Their cancelled history is retained.
async function main() {
  const target = targetConnection();
  execFileSync(
    "docker",
    [
      "exec",
      "leave-calendar-supabase-test-app-1",
      "node",
      "-e",
      `if(new URL(process.env.SUPABASE_DATABASE_URL).username!==${JSON.stringify(`postgres.${target.ref}`)} || process.env.APP_BASE_URL!=='http://127.0.0.1:3001' || process.env.ENABLE_REQUEST_QUEUE_TOOLS!=='true' || process.env.N8N_NOTIFICATION_WEBHOOK_URL!=='http://n8n:5678/webhook/test-mailpit-notifications')process.exit(1)`,
    ],
    { stdio: "pipe" },
  );
  const sql = connect(target);
  const origin = "http://127.0.0.1:3001";
  const account = JSON.parse(
    fs.readFileSync(
      path.join(root, ".local-development/supabase-test/test-login.json"),
      "utf8",
    ),
  );
  assert.equal(account.projectRef, target.ref);
  const requestId = randomUUID();
  const fixtures = ["manager", "hr_manager"].map((role) => ({
    id: randomUUID(),
    role,
    email: `queue.${randomBytes(8).toString("hex")}@supabase-test.invalid`,
    password: randomBytes(24).toString("base64url"),
  }));
  const [supervisor] = fixtures;
  const applicant = `TEST - Review queue ${requestId}`;
  let directorCookie = "";
  const cookies = [];
  const call = (
    route,
    cookie = directorCookie,
    method = "GET",
    body,
    requestOrigin = origin,
  ) =>
    fetch(origin + route, {
      method,
      headers: {
        Origin: requestOrigin,
        "Content-Type": "application/json",
        ...(cookie ? { Cookie: cookie } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(60000),
    });
  async function data(response) {
    assert.ok(response.ok, `Test API returned ${response.status}`);
    return (await response.json()).data;
  }
  async function login(user) {
    const response = await call("/api/v1/auth/login", "", "POST", {
      email: user.email,
      password: user.password,
    });
    assert.equal(response.status, 200);
    return response.headers
      .getSetCookie()
      .map((entry) => entry.split(";")[0])
      .join("; ");
  }
  async function fingerprint() {
    const result = {};
    for (const table of [
      "employees",
      "employee_department_memberships",
      "annual_leave_accounts",
      "annual_leave_ledger",
      "excuse_balance_accounts",
      "excuse_balance_ledger",
    ]) {
      [result[table]] = await sql.unsafe(
        `select count(*)::int as count, md5(coalesce(string_agg(md5(to_jsonb(t)::text),'' order by md5(to_jsonb(t)::text)),'')) as checksum from public.${table} t`,
      );
    }
    [result.requests] =
      await sql`select count(*)::int as count, md5(coalesce(string_agg(md5(to_jsonb(t)::text),'' order by id),'')) as checksum from public.leave_requests t where id <> ${requestId}`;
    [result.users] =
      await sql`select count(*)::int as count, md5(coalesce(string_agg(md5(to_jsonb(t)::text),'' order by id),'')) as checksum from public.users t where id not in ${sql(fixtures.map((user) => user.id))}`;
    return result;
  }
  const detail = async () =>
    (await data(await call(`/api/v1/requests/${requestId}`))).request;
  const group = async (action, version) =>
    data(
      await call(
        `/api/v1/requests/${requestId}/review-group`,
        directorCookie,
        "PATCH",
        { action, version, note: "Synthetic queue verification" },
      ),
    );
  const decide = async (cookie, body) =>
    call(`/api/v1/requests/${requestId}/actions`, cookie, "POST", body);
  let before;
  let complete = false;
  try {
    directorCookie = await login(account);
    before = await fingerprint();
    for (const user of fixtures) {
      const salt = randomBytes(16);
      const hash = scryptSync(user.password, salt, 64, {
        N: 16384,
        maxmem: 64 * 1024 * 1024,
        p: 1,
        r: 8,
      });
      await sql`insert into public.users (id, email, display_name, role, password_hash, password_salt, must_change_password, password_changed_at)
        values (${user.id}, ${user.email}, ${`TEST - Queue ${user.role}`}, ${user.role}, ${hash.toString("base64url")}, ${salt.toString("base64url")}, false, now())`;
      cookies.push(await login(user));
    }
    await sql`insert into public.leave_requests (id, external_request_id, employee_name, employee_email, department_code,
      leave_type_code, leave_category, leave_category_code, start_date, end_date, reason, notes, source, payload_hash, submitted_at, supervisor_email, assigned_manager_user_id)
      values (${requestId}, ${`queue-test:${requestId}`}, ${applicant}, 'queue.applicant@supabase-test.invalid', 'reception',
      'full_day', 'Sick Leave', 'sick_leave', '2030-03-15', '2030-03-15', 'Synthetic queue test', 'Cancel after verification', 'queue_test', ${randomBytes(32).toString("hex")}, now(), ${supervisor.email}, ${supervisor.id})`;
    const original = await detail();
    assert.equal(original.status, "pending");
    const path = `/api/v1/requests/${requestId}/review-group`;
    const holdBody = { action: "review_later", version: original.version };
    assert.equal((await call(path, "", "PATCH", holdBody)).status, 401);
    assert.equal((await call(path, cookies[0], "PATCH", holdBody)).status, 403);
    assert.equal(
      (
        await call(
          path,
          directorCookie,
          "PATCH",
          holdBody,
          "https://untrusted.example",
        )
      ).status,
      403,
    );
    await group("review_later", original.version);
    let current = await detail();
    assert.equal(current.status, "pending");
    assert.equal(current.workflowStage, original.workflowStage);
    assert.deepEqual(
      [current.startDate, current.endDate],
      [original.startDate, original.endDate],
    );
    assert.ok(current.reviewLater);
    assert.equal(
      (
        await decide(cookies[0], {
          action: "approve",
          version: current.version,
          coverageConfirmed: true,
        })
      ).status,
      422,
    );
    const filters = new URLSearchParams({
      employee: applicant,
      category: "sick_leave",
      department: "reception",
      from: "2030-03-01",
      to: "2030-03-31",
    });
    for (const view of ["all", "action_needed"])
      assert.equal(
        (await data(await call(`/api/v1/requests?${filters}&view=${view}`)))
          .total,
        0,
      );
    assert.equal(
      (await data(await call(`/api/v1/requests?${filters}&view=review_later`)))
        .total,
      1,
    );
    assert.equal(
      (
        await call(path, directorCookie, "PATCH", {
          action: "restore_review",
          version: original.version,
        })
      ).status,
      409,
    );
    await group("restore_review", current.version);
    current = await detail();
    assert.equal(current.reviewLater, null);
    assert.equal(
      (
        await decide(directorCookie, {
          action: "approve",
          version: current.version,
        })
      ).status,
      403,
    );
    await data(
      await decide(cookies[0], {
        action: "approve",
        version: current.version,
        coverageConfirmed: true,
      }),
    );
    current = await detail();
    await data(
      await decide(cookies[1], {
        action: "approve",
        version: current.version,
        balanceVerified: true,
      }),
    );
    current = await detail();
    assert.equal(current.workflowStage, "director_review");
    await group("review_later", current.version);
    current = await detail();
    assert.equal(
      (
        await decide(directorCookie, {
          action: "approve",
          version: current.version,
        })
      ).status,
      422,
    );
    await group("restore_review", current.version);
    current = await detail();
    await data(
      await decide(directorCookie, {
        action: "approve",
        version: current.version,
      }),
    );
    current = await detail();
    assert.equal(current.status, "approved");
    assert.equal(
      current.audit.filter((event) => event.kind === "review_queue").length,
      4,
    );
    const page = await call("/requests");
    assert.equal(page.status, 200);
    const html = await page.text();
    for (const label of [
      "Review later",
      "Select all matching pending requests",
      "All leave categories",
      "Dates from",
    ])
      assert.ok(html.includes(label), `Rendered page missing ${label}`);
    complete = true;
  } finally {
    try {
      const [exists] =
        await sql`select id from public.leave_requests where id=${requestId} and source='queue_test' and employee_name=${applicant}`;
      if (exists && directorCookie) {
        const current = await detail();
        if (["pending", "approved"].includes(current.status))
          await data(
            await decide(directorCookie, {
              action: "cancel",
              version: current.version,
              note: "Synthetic queue verification complete",
            }),
          );
      }
      for (const user of fixtures) {
        await sql`delete from public.auth_sessions where user_id=${user.id}`;
        await sql`update public.users set is_active=false where id=${user.id} and email=${user.email}`;
      }
      if (before)
        assert.deepEqual(
          await fingerprint(),
          before,
          "Existing requests, users, roster or balances changed during the test.",
        );
      if (complete) {
        const report = {
          testedAt: new Date().toISOString(),
          testProject: target.ref,
          requestId,
          reviewLaterAndRestore: true,
          approvalBlockedWhileDeferred: true,
          originalApprovalStagesPreserved: true,
          versionConflictsRejected: true,
          authorizationAndOriginChecked: true,
          auditRetained: true,
          syntheticRequestCancelled: true,
          syntheticAccountsDisabled: true,
          existingDataUnchanged: true,
          productionWrites: 0,
          externalEmailDelivery: false,
          browserClickThrough: false,
        };
        fs.writeFileSync(
          path.join(
            root,
            ".local-development/supabase-test/request-queue-report.json",
          ),
          JSON.stringify(report, null, 2),
        );
        console.log(JSON.stringify(report, null, 2));
      }
    } finally {
      await sql.end({ timeout: 5 });
    }
  }
}
main().catch((error) => {
  console.error(
    error.name === "PostgresError"
      ? `Test queue smoke failed (PostgreSQL ${error.code}).`
      : error.message.replace(
          /postgres(?:ql)?:\/\/[^\s]+/gu,
          "[redacted connection]",
        ),
  );
  process.exitCode = 1;
});
