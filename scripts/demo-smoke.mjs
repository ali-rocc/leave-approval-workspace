import assert from "node:assert/strict";
import fs from "node:fs";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { parseEnv } from "node:util";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
// Read only the generated demo environment, never .env.local or inherited service settings.
const env = parseEnv(fs.readFileSync(".env.demo", "utf8"));
const port = env.DEMO_PORT || "3100";
assert.match(port, /^\d{1,5}$/);
const origin = `http://localhost:${port}`;
const savedPath = ".local-development/demo-login.json";
const saved = fs.existsSync(savedPath)
  ? JSON.parse(fs.readFileSync(savedPath, "utf8"))
  : {};
let cookie = "";
async function api(route, body, method = body ? "POST" : "GET") {
  const response = await fetch(origin + route, {
    method,
    headers: {
      Cookie: cookie,
      Origin: origin,
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await response.json();
  assert.ok(
    response.ok,
    `${route}: ${response.status} ${JSON.stringify(json)}`,
  );
  const nextCookie = response.headers.get("set-cookie");
  if (nextCookie) cookie = nextCookie.split(";")[0];
  return json.data;
}
const health = await fetch(origin + "/api/health");
assert.equal(health.status, 200);
assert.equal((await fetch(origin + "/api/v1/requests")).status, 401);
const password = saved.password || env.DOCKER_ADMIN_PASSWORD;
const login = await api("/api/v1/auth/login", {
  email: "director@example.test",
  password,
});
if (login.session.user.mustChangePassword) {
  const newPassword = randomBytes(24).toString("hex");
  await api("/api/v1/auth/change-password", {
    currentPassword: password,
    newPassword,
  });
  fs.mkdirSync(".local-development", { recursive: true });
  fs.writeFileSync(
    savedPath,
    JSON.stringify({ email: "director@example.test", password: newPassword }),
    { mode: 0o600 },
  );
}
const directorCookie = cookie;
const suffix = randomUUID().slice(0, 8);
const users = {};
for (const [role, label] of [
  ["manager", "Supervisor"],
  ["hr_manager", "HR"],
  ["viewer", "Viewer"],
]) {
  cookie = directorCookie;
  const email = `sample.${role}.${suffix}@example.test`;
  const password = randomBytes(24).toString("hex");
  await api("/api/v1/users", {
    displayName: `Sample ${label}`,
    role,
    email,
    password,
  });
  cookie = "";
  await api("/api/v1/auth/login", { email, password });
  await api("/api/v1/auth/change-password", {
    currentPassword: password,
    newPassword: password + "changed",
  });
  users[role] = { email, cookie };
}
cookie = directorCookie;
const now = new Date();
const date = new Date(now.getTime() + 7 * 86400000).toISOString().slice(0, 10);
const payload = {
  externalRequestId: `demo:${suffix}`,
  employeeName: "Dr. Sample Alpha",
  employeeEmail: "doctor.alpha@example.test",
  supervisorEmail: users.manager.email,
  departmentCode: "doctors",
  leaveType: "full_day",
  leaveCategory: "Sick Leave",
  startDate: date,
  endDate: date,
  startTime: null,
  endTime: null,
  reason: "Synthetic first-use verification",
  notes: "Demo only",
  documentUrl: null,
  source: "google_forms",
  submittedAt: now.toISOString(),
};
const body = JSON.stringify(payload);
const timestamp = now.toISOString();
const signature =
  "sha256=" +
  createHmac("sha256", env.N8N_INGESTION_SECRET)
    .update(`${timestamp}.${body}`)
    .digest("hex");
const send = () =>
  fetch(origin + "/api/v1/leave-requests", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Leave-Timestamp": timestamp,
      "X-Leave-Signature": signature,
    },
    body,
  });
const submitted = await send();
const json = await submitted.json();
assert.equal(submitted.status, 201, JSON.stringify(json));
const id = json.data.request.id;
const replay = await send();
assert.equal(replay.status, 200);
assert.equal((await replay.json()).data.idempotentReplay, true);
const forbidden = await fetch(origin + `/api/v1/requests/${id}/actions`, {
  method: "POST",
  headers: {
    Cookie: users.viewer.cookie,
    Origin: origin,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ action: "approve", version: 1 }),
});
assert.equal(forbidden.status, 403);
for (const role of ["manager", "hr_manager", "director"]) {
  cookie = role === "director" ? directorCookie : users[role].cookie;
  const detail = await api(`/api/v1/requests/${id}`);
  await api(`/api/v1/requests/${id}/actions`, {
    action: "approve",
    version: detail.request.version,
    ...(role === "manager" ? { coverageConfirmed: true } : {}),
    ...(role === "hr_manager" ? { balanceVerified: true } : {}),
    note: "Synthetic demo review",
  });
}
const final = await api(`/api/v1/requests/${id}`);
assert.equal(final.request.status, "approved");
await api(`/api/v1/calendar?start=${date}&end=${date}`);
for (const route of [
  "/",
  "/requests",
  "/people",
  "/settings",
  "/annual-leave",
  "/excuse-balances",
]) {
  const response = await fetch(origin + route, {
    headers: { Cookie: directorCookie },
  });
  assert.equal(response.status, 200, route);
  assert.ok(
    (await response.text()).includes("Leave Approval Workspace"),
    route,
  );
}
console.log(
  "Passed: startup, login, password change, role accounts, signed intake, replay, viewer denial, supervisor/HR/director approval, calendar and main pages. No email sent.",
);
