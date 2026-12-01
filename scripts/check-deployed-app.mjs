const input = process.argv[2]?.trim();
if (!input) {
  console.error("Usage: npm run deploy:smoke -- https://your-app.example");
  process.exit(2);
}

let baseUrl;
try {
  baseUrl = new URL(input);
} catch {
  console.error("The deployment origin is not a valid URL.");
  process.exit(2);
}

if (
  baseUrl.protocol !== "https:" ||
  baseUrl.pathname !== "/" ||
  baseUrl.search ||
  baseUrl.hash
) {
  console.error(
    "Use the canonical HTTPS origin without a path, query, or fragment.",
  );
  process.exit(2);
}

const checks = [];
const bypassSecret = process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim();
const baseHeaders = bypassSecret
  ? { "x-vercel-protection-bypass": bypassSecret }
  : {};

function pass(label) {
  checks.push({ kind: "pass", label });
}

function fail(label, detail) {
  checks.push({ kind: "fail", label, detail });
}

async function request(pathname, init = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    return await fetch(new URL(pathname, baseUrl), {
      ...init,
      headers: { ...baseHeaders, ...init.headers },
      redirect: "manual",
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

async function check(name, operation) {
  try {
    await operation();
    pass(name);
  } catch (error) {
    fail(name, error?.message ?? "unknown error");
  }
}

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

await check("liveness endpoint", async () => {
  const response = await request("/api/health");
  requireCondition(
    response.status === 200,
    `expected 200, got ${response.status}`,
  );
  const body = await response.json();
  requireCondition(body?.status === "ok", "unexpected health response");
  requireCondition(
    response.headers.get("cache-control")?.includes("no-store"),
    "health response is cacheable",
  );
});

await check("login security headers", async () => {
  const response = await request("/login");
  requireCondition(
    response.status === 200,
    `expected 200, got ${response.status}`,
  );
  requireCondition(
    response.headers
      .get("content-security-policy")
      ?.includes("frame-ancestors 'none'"),
    "CSP is missing",
  );
  requireCondition(
    response.headers.get("x-robots-tag")?.includes("noindex"),
    "no-index header is missing",
  );
  requireCondition(
    response.headers.get("strict-transport-security")?.includes("max-age="),
    "HSTS is missing",
  );
});

await check("private session endpoint", async () => {
  const response = await request("/api/v1/auth/session");
  requireCondition(
    response.status === 401,
    `expected 401, got ${response.status}`,
  );
  requireCondition(
    response.headers.get("cache-control")?.includes("no-store"),
    "authentication response is cacheable",
  );
  const body = await response.json();
  requireCondition(
    body?.error?.code === "AUTHENTICATION_REQUIRED",
    "unexpected unauthenticated response",
  );
});

await check("signed intake rejection", async () => {
  const response = await request("/api/v1/leave-requests", {
    body: "{}",
    headers: {
      "Content-Type": "application/json",
      "X-Leave-Signature": `sha256=${"0".repeat(64)}`,
      "X-Leave-Timestamp": new Date().toISOString(),
    },
    method: "POST",
  });
  requireCondition(
    response.status === 401,
    `expected 401, got ${response.status}`,
  );
  const body = await response.json();
  requireCondition(
    body?.error?.code === "INVALID_SIGNATURE",
    "invalid HMAC was not rejected as expected",
  );
});

for (const result of checks) {
  if (result.kind === "pass") {
    console.log(`[PASS] ${result.label}`);
  } else {
    console.error(`[FAIL] ${result.label}: ${result.detail}`);
  }
}

const failures = checks.filter((result) => result.kind === "fail").length;
console.log(`\nPost-deployment smoke test: ${failures} failure(s).`);
if (failures > 0) process.exitCode = 1;
