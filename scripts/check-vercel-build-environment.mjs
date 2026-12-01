if (process.env.VERCEL !== "1") {
  console.log("Vercel environment gate skipped outside Vercel.");
  process.exit(0);
}

const failures = [];

function fail(name, message) {
  failures.push(`${name}: ${message}`);
}

function parseUrl(name, value) {
  if (!value?.trim()) {
    fail(name, "missing");
    return null;
  }
  try {
    return new URL(value.trim());
  } catch {
    fail(name, "invalid URL");
    return null;
  }
}

function isPrivateHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    ["localhost", "127.0.0.1", "::1"].includes(host) ||
    host.endsWith(".local") ||
    host.endsWith(".test") ||
    host.endsWith(".example") ||
    host.endsWith(".invalid") ||
    ["example.com", "example.net", "example.org"].some(
      (domain) => host === domain || host.endsWith(`.${domain}`),
    )
  ) {
    return true;
  }
  const octets = host.split(".").map(Number);
  return (
    octets.length === 4 &&
    octets.every(
      (octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255,
    ) &&
    (octets[0] === 10 ||
      octets[0] === 127 ||
      (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
      (octets[0] === 192 && octets[1] === 168))
  );
}

function secret(name) {
  const value = process.env[name]?.trim() ?? "";
  if (value.length < 32) {
    fail(name, "must contain at least 32 characters");
    return null;
  }
  if (/replace|your[-_ ]?secret|placeholder/i.test(value)) {
    fail(name, "looks like a placeholder");
    return null;
  }
  return value;
}

const appUrl = parseUrl("APP_BASE_URL", process.env.APP_BASE_URL);
if (
  appUrl &&
  (appUrl.protocol !== "https:" ||
    appUrl.pathname !== "/" ||
    appUrl.search ||
    appUrl.hash ||
    appUrl.username ||
    appUrl.password ||
    isPrivateHost(appUrl.hostname))
) {
  fail("APP_BASE_URL", "must be the canonical public HTTPS origin");
}

const webhookUrl = parseUrl(
  "N8N_NOTIFICATION_WEBHOOK_URL",
  process.env.N8N_NOTIFICATION_WEBHOOK_URL,
);
if (
  webhookUrl &&
  (webhookUrl.protocol !== "https:" ||
    isPrivateHost(webhookUrl.hostname) ||
    webhookUrl.username ||
    webhookUrl.password ||
    !webhookUrl.pathname.startsWith("/webhook/") ||
    webhookUrl.pathname.startsWith("/webhook-test/"))
) {
  fail(
    "N8N_NOTIFICATION_WEBHOOK_URL",
    "must be an active public HTTPS production webhook",
  );
}

const databaseUrl = parseUrl(
  "SUPABASE_DATABASE_URL",
  process.env.SUPABASE_DATABASE_URL,
);
let databasePassword = "";
if (databaseUrl) {
  try {
    databasePassword = decodeURIComponent(databaseUrl.password);
  } catch {
    fail("SUPABASE_DATABASE_URL", "contains invalid percent encoding");
  }
}
if (
  databaseUrl &&
  (!["postgres:", "postgresql:"].includes(databaseUrl.protocol) ||
    !databaseUrl.hostname.endsWith(".pooler.supabase.com") ||
    databaseUrl.port !== "6543" ||
    databaseUrl.pathname !== "/postgres" ||
    !databaseUrl.username ||
    !databasePassword ||
    /your-password|replace|placeholder/i.test(databasePassword))
) {
  fail(
    "SUPABASE_DATABASE_URL",
    "must be the populated transaction-pooler URI on port 6543",
  );
}

const ca = process.env.SUPABASE_CA_CERT_BASE64?.trim();
if (!ca) {
  fail("SUPABASE_CA_CERT_BASE64", "missing");
} else {
  const pem = Buffer.from(ca, "base64").toString("utf8");
  if (
    !pem.includes("-----BEGIN CERTIFICATE-----") ||
    !pem.includes("-----END CERTIFICATE-----")
  ) {
    fail("SUPABASE_CA_CERT_BASE64", "is not a base64-encoded PEM certificate");
  }
}

const ingestionSecret = secret("N8N_INGESTION_SECRET");
const notificationSecret = secret("N8N_NOTIFICATION_SECRET");
if (
  ingestionSecret &&
  notificationSecret &&
  ingestionSecret === notificationSecret
) {
  fail("n8n secrets", "ingestion and notification credentials must differ");
}

try {
  if (!process.env.APP_TIME_ZONE?.trim()) throw new Error("missing");
  new Intl.DateTimeFormat("en", {
    timeZone: process.env.APP_TIME_ZONE,
  }).format();
} catch {
  fail("APP_TIME_ZONE", "must be a valid IANA timezone");
}

if (failures.length > 0) {
  console.error("Vercel environment validation failed:");
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(
  `Vercel ${process.env.VERCEL_ENV ?? "unknown"} environment passed the non-secret configuration gate.`,
);
