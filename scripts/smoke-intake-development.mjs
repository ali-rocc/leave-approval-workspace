import assert from "node:assert/strict";
import fs from "node:fs";
import postgres from "postgres";
import { projectFormValues } from "../src/lib/domain/intake.ts";

if (
  !process.env.POSTGRES_PASSWORD ||
  !process.env.DOCKER_ADMIN_PASSWORD ||
  !process.env.N8N_NOTIFICATION_SECRET
)
  throw new Error("Use --env-file=.env.development");
const origin = "http://localhost:3000";
const sql = postgres(
  `postgresql://leave_calendar:${encodeURIComponent(process.env.POSTGRES_PASSWORD)}@127.0.0.1:54322/leave_calendar`,
  { max: 1 },
);
async function api(route, cookie, body, customOrigin = origin) {
  return fetch(origin + route, {
    method: body ? "POST" : "GET",
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body
        ? {
            "Content-Type": "application/json",
            Origin: customOrigin,
            "Sec-Fetch-Site":
              customOrigin === origin ? "same-origin" : "cross-site",
          }
        : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
async function data(response) {
  const json = await response.json();
  assert.ok(response.ok, `${response.status}: ${JSON.stringify(json)}`);
  return json.data;
}
async function login(email) {
  const response = await api("/api/v1/auth/login", null, {
    email,
    password: process.env.DOCKER_ADMIN_PASSWORD,
  });
  assert.equal(response.status, 200, `Login failed for ${email}`);
  return response.headers.get("set-cookie").split(";")[0];
}
async function submit(rowNumber, fields) {
  return data(
    await fetch("http://localhost:5679/webhook/local-v2-intake-test", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.N8N_NOTIFICATION_SECRET}`,
      },
      body: JSON.stringify({ rowNumber, fields }),
    }),
  );
}
try {
  const [source] =
    await sql`select next_row from public.intake_sources where id='local-fixtures'`;
  assert.ok(source, "Seed the local fixture source first");
  const layout = JSON.parse(
    fs.readFileSync(
      "n8n-local/fixtures/unified-production-layout.sample.json",
      "utf8",
    ),
  );
  const rawExcuse = { ...layout.excuse, Timestamp: new Date().toISOString() };
  const setAnswer = (row, prefix, value) => {
    const header = Object.keys(row).find((key) => key.startsWith(prefix));
    assert.ok(header, `Missing fixture header: ${prefix}`);
    row[header] = value;
  };
  const fields = projectFormValues(rawExcuse);
  const invalidFields = { ...rawExcuse };
  setAnswer(invalidFields, "Employee's Email", "incorrect");
  setAnswer(invalidFields, "End Excuse Time", "4:00 PM");
  const bad = await submit(source.next_row, invalidFields);
  assert.equal(bad.state, "needs_attention");
  const valid = await submit(source.next_row + 1, rawExcuse);
  assert.equal(valid.state, "processed");
  const replay = await submit(source.next_row, invalidFields);
  assert.equal(replay.submissionId, bad.submissionId);
  assert.equal(replay.replay, true);
  console.log(
    "n8n HMAC signing, bad-row receipt, valid processing and idempotent replay passed.",
  );
  const director = await login("director@local.test"),
    supervisor = await login("supervisor@local.test"),
    hr = await login("hr@local.test"),
    viewer = await login("viewer@local.test");
  assert.equal((await api("/api/v1/submissions", null)).status, 401);
  assert.equal((await api("/api/v1/submissions", viewer)).status, 403);
  const route = `/api/v1/submissions/${bad.submissionId}`;
  const detail = await data(await api(route, director));
  assert.equal((await api(route, supervisor)).status, 403);
  const mutation = {
    action: "correct_retry",
    version: detail.version,
    fields: { employeeEmail: fields.employeeEmail, endTime: fields.endTime },
    note: "Verified local synthetic correction",
  };
  assert.equal(
    (await api(route + "/actions", supervisor, mutation)).status,
    403,
  );
  assert.equal(
    (await api(route + "/actions", hr, mutation, "https://untrusted.example"))
      .status,
    403,
  );
  const page = await api(`/submissions?id=${bad.submissionId}`, director);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Submission issues/);
  let messages = [];
  for (let attempt = 0; attempt < 20; attempt++) {
    messages =
      (await (await fetch("http://localhost:8025/api/v1/messages")).json())
        .messages ?? [];
    if (
      messages.some(
        (m) => m.Subject === "Your submission needs a correction",
      ) &&
      messages.filter(
        (m) =>
          m.Subject === "Submission needs attention: Local Sample Applicant",
      ).length >= 2
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  assert.ok(
    messages.some((m) => m.Subject === "Your submission needs a correction"),
    "Applicant issue email not captured",
  );
  assert.ok(
    messages.filter(
      (m) => m.Subject === "Submission needs attention: Local Sample Applicant",
    ).length >= 2,
    "Staff issue emails not captured",
  );
  const [delivery] =
    await sql`select count(*)::int as total from public.notification_outbox where intake_submission_id=${bad.submissionId} and status='sent'`;
  assert.equal(delivery.total, 3);
  const corrected = await data(await api(route + "/actions", hr, mutation));
  assert.equal(corrected.state, "processed");
  assert.equal(corrected.original_values.employeeEmail, "incorrect");
  assert.equal((await api(route + "/actions", hr, mutation)).status, 409);
  const needsReview = { ...rawExcuse };
  setAnswer(
    needsReview,
    "Availability of a replacement employee",
    "Someone can help",
  );
  const example = await submit(source.next_row + 2, needsReview);
  assert.equal(example.state, "needs_attention");
  const leave = await submit(source.next_row + 3, {
    ...layout.leave,
    Timestamp: new Date().toISOString(),
  });
  assert.equal(
    leave.state,
    "processed",
    "Production-layout leave did not process",
  );
  fs.mkdirSync(".local-development", { recursive: true });
  fs.writeFileSync(
    ".local-development/smoke-report.json",
    JSON.stringify(
      {
        testedAt: new Date().toISOString(),
        correctedSubmissionId: bad.submissionId,
        validRequestId: valid.requestId,
        validLeaveRequestId: leave.requestId,
        reviewUrl: `${origin}/submissions?id=${example.submissionId}`,
        capturedIssueEmails: delivery.total,
      },
      null,
      2,
    ),
  );
  console.log(
    "Production leave/excuse form layouts, session roles, same-origin protection, email delivery/acknowledgement, correction and stale-version protection passed.",
  );
  console.log(
    `Review the remaining synthetic issue: ${origin}/submissions?id=${example.submissionId}`,
  );
  console.log(
    "Captured emails: http://localhost:8025. Login details: .local-development/login.txt",
  );
} finally {
  await sql.end();
}
