import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  connect,
  readConfig,
  root,
  targetConnection,
} from "./supabase-test-config.mjs";

// Exercise signed receipt from n8n's network and the test app's issue APIs.
// The deliberately invalid applicant can never create a leave request or email.
async function main() {
  const config = readConfig();
  const target = targetConnection(config);
  execFileSync(
    "docker",
    [
      "exec",
      "leave-calendar-supabase-test-app-1",
      "node",
      "-e",
      `if(new URL(process.env.SUPABASE_DATABASE_URL).username!==${JSON.stringify(`postgres.${target.ref}`)} || process.env.APP_BASE_URL!=='http://127.0.0.1:3001' || process.env.N8N_NOTIFICATION_WEBHOOK_URL!=='http://n8n:5678/webhook/test-mailpit-notifications')process.exit(1)`,
    ],
    { stdio: "pipe" },
  );
  const sql = connect(target);
  const origin = "http://127.0.0.1:3001";
  const sourceId = "supabase-test-unified-form";
  const account = JSON.parse(
    fs.readFileSync(
      path.join(root, ".local-development/supabase-test/test-login.json"),
      "utf8",
    ),
  );
  assert.equal(account.projectRef, target.ref);
  let cookie = "";
  let submissionId;
  let dismissed = false;
  const call = (route, method = "GET", body) =>
    fetch(origin + route, {
      method,
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        ...(cookie ? { Cookie: cookie } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(60000),
    });
  const data = async (response) => {
    assert.ok(response.ok, `Test API returned ${response.status}`);
    return (await response.json()).data;
  };
  const fixture = {
    sourceId,
    fields: {
      requestKind: "excuse",
      employeeName: `TEST - Intake connection check ${Date.now()}`,
      employeeEmail: "intentionally-invalid",
      departmentCode: "reception",
      startDate: "2030-01-15",
      startTime: "16:00",
      endTime: "14:00",
      duration: "1 hour",
      reason: "Synthetic connection check; dismiss after verification",
      replacementAvailability: "no",
      submittedAt: new Date().toISOString(),
    },
  };
  function submit() {
    const body = JSON.stringify(fixture);
    const timestamp = new Date().toISOString();
    const signature =
      "sha256=" +
      createHmac("sha256", config.N8N_INGESTION_SECRET)
        .update(`${timestamp}.${body}`)
        .digest("hex");
    const code = `fetch('http://host.docker.internal:3001/api/v1/integrations/n8n/intake/submissions',{method:'POST',headers:${JSON.stringify({ "Content-Type": "application/json", "X-Leave-Timestamp": timestamp, "X-Leave-Signature": signature })},body:${JSON.stringify(body)},signal:AbortSignal.timeout(60000)}).then(async r=>console.log(JSON.stringify({status:r.status,result:await r.json()}))).catch(()=>{console.error('Test intake request failed');process.exitCode=1});`;
    return JSON.parse(
      execFileSync(
        "docker",
        ["exec", "-i", "leave-approval-workspace-n8n-1", "node"],
        { input: code, encoding: "utf8" },
      ),
    );
  }
  async function dismiss() {
    const detail = await data(
      await call(`/api/v1/submissions/${submissionId}`),
    );
    if (detail.state === "dismissed") {
      dismissed = true;
      return;
    }
    const result = await data(
      await call(`/api/v1/submissions/${submissionId}/actions`, "POST", {
        action: "dismiss",
        version: detail.version,
        note: "Synthetic Supabase test connection check completed; no real applicant or leave request.",
      }),
    );
    assert.equal(result.state, "dismissed");
    dismissed = true;
  }
  try {
    const [source] =
      await sql`select is_active,intake_mode,date_order from public.intake_sources where id=${sourceId}`;
    assert.equal(source?.is_active, true);
    assert.equal(source.intake_mode, "trigger");
    assert.equal(source.date_order, "DMY");
    const login = await call("/api/v1/auth/login", "POST", {
      email: account.email,
      password: account.password,
    });
    assert.equal(login.status, 200);
    cookie = login.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    assert.ok(cookie);
    const first = submit();
    assert.equal(first.status, 201, JSON.stringify(first.result.error));
    submissionId = first.result.data.submissionId;
    assert.equal(first.result.data.state, "needs_attention");
    assert.equal(first.result.data.requestId, null);
    const replay = submit();
    assert.equal(replay.status, 200);
    assert.equal(replay.result.data.submissionId, submissionId);
    assert.equal(replay.result.data.replay, true);
    const list = await data(
      await call(
        `/api/v1/submissions?state=open&search=${encodeURIComponent(fixture.fields.employeeName)}`,
      ),
    );
    assert.equal(list.total, 1);
    assert.equal(list.submissions[0].id, submissionId);
    const summary = await data(await call("/api/v1/submissions/summary"));
    assert.ok(summary.needs_attention >= 1 && summary.open >= 1);
    const detail = await data(
      await call(`/api/v1/submissions/${submissionId}`),
    );
    assert.ok(detail.issues.some((issue) => issue.field === "employeeEmail"));
    assert.equal(detail.request_id, null);
    assert.equal(detail.date_order, "DMY");
    const page = await call(`/submissions?id=${submissionId}`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.ok(
      html.includes("Open Mailpit") && html.includes("http://127.0.0.1:8026"),
    );
    const deadline = Date.now() + 45000;
    let staffAlerts = [];
    do {
      staffAlerts =
        await sql`select u.role, n.status, n.provider_message_id from public.notification_outbox n join public.users u on u.id=n.recipient_user_id where n.intake_submission_id=${submissionId} and n.event_type='submission_staff_issue' and u.role in ('hr_manager','director')`;
      if (
        staffAlerts.length &&
        staffAlerts.every((alert) => alert.status === "sent")
      )
        break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    } while (Date.now() < deadline);
    assert.ok(
      staffAlerts.some((alert) => alert.role === "hr_manager"),
      "No HR alert queued",
    );
    assert.ok(
      staffAlerts.some((alert) => alert.role === "director"),
      "No director alert queued",
    );
    for (const alert of staffAlerts) {
      assert.equal(alert.status, "sent", "A staff alert did not reach Mailpit");
      assert.ok(alert.provider_message_id?.startsWith("mailpit:"));
      const captured = await fetch(
        `http://127.0.0.1:8026/api/v1/message/${encodeURIComponent(alert.provider_message_id.slice(8))}`,
        { signal: AbortSignal.timeout(10000) },
      );
      assert.equal(captured.status, 200);
      const email = await captured.json();
      assert.ok(
        email.To.length &&
          email.To.every((recipient) =>
            recipient.Address.endsWith("@supabase-test.invalid"),
          ),
      );
      assert.ok(email.Text.includes(submissionId));
      assert.ok(email.Subject.startsWith("[TEST]"));
    }
    // Correction must persist while remaining invalid, never creating a real request.
    const corrected = await data(
      await call(`/api/v1/submissions/${submissionId}/actions`, "POST", {
        action: "correct_retry",
        version: detail.version,
        note: "Verify issue correction on the synthetic test submission.",
        fields: { reason: "Synthetic connection check: correction saved" },
      }),
    );
    assert.equal(corrected.state, "needs_attention");
    assert.equal(
      corrected.current_values.reason,
      "Synthetic connection check: correction saved",
    );
    assert.equal(corrected.request_id, null);
    await dismiss();
    const remaining = await data(
      await call(
        `/api/v1/submissions?state=open&search=${encodeURIComponent(fixture.fields.employeeName)}`,
      ),
    );
    assert.equal(remaining.total, 0);
    const retained = await data(
      await call(`/api/v1/submissions/${submissionId}`),
    );
    assert.equal(retained.state, "dismissed");
    assert.equal(retained.request_id, null);
    assert.ok(retained.events.some((event) => event.action === "dismiss"));
    const [notification] =
      await sql`select count(*)::int as sent from public.notification_outbox where intake_submission_id=${submissionId} and status='sent'`;
    // Sent here means captured by the isolated Mailpit worker, never external delivery.
    const report = {
      testedAt: new Date().toISOString(),
      projectRef: target.ref,
      submissionId,
      signedReceiptFromN8nNetwork: true,
      invalidResponseVisibleInIssues: true,
      summaryCountedIssue: true,
      replayDeduplicated: true,
      correctionSaved: true,
      syntheticIssueDismissed: true,
      historyRetained: true,
      leaveRequestCreated: false,
      externalEmailsSent: 0,
      emailsCaptured: notification.sent,
      hrAndDirectorAlertsCaptured: true,
      recipientsRewritten: true,
      productionWrites: 0,
      googleFormSubmissionTested: false,
    };
    fs.writeFileSync(
      path.join(
        root,
        ".local-development/supabase-test/intake-smoke-report.json",
      ),
      JSON.stringify(report, null, 2),
    );
    console.log(JSON.stringify(report));
  } finally {
    try {
      if (submissionId && cookie && !dismissed) await dismiss();
    } finally {
      if (cookie) await call("/api/v1/auth/logout", "POST", {});
      await sql.end({ timeout: 5 });
    }
  }
}

main().catch((error) => {
  console.error(
    error.name === "PostgresError"
      ? `Test intake smoke failed (PostgreSQL ${error.code}).`
      : error.message,
  );
  process.exitCode = 1;
});
