import process from "node:process";

import postgres from "postgres";

const databaseUrl = process.env.SUPABASE_DATABASE_URL?.trim();
const certificate = process.env.SUPABASE_CA_CERT_BASE64?.trim();
const notificationSecret = process.env.N8N_NOTIFICATION_SECRET?.trim();
const webhookUrl = process.env.N8N_NOTIFICATION_WEBHOOK_URL?.trim();
if (!databaseUrl || !notificationSecret || !webhookUrl) {
  throw new Error(
    "SUPABASE_DATABASE_URL, N8N_NOTIFICATION_SECRET, and N8N_NOTIFICATION_WEBHOOK_URL are required",
  );
}
if (notificationSecret.length < 32) {
  throw new Error(
    "N8N_NOTIFICATION_SECRET must contain at least 32 characters",
  );
}
const parsedWebhook = new URL(webhookUrl);
const localHttp =
  parsedWebhook.protocol === "http:" &&
  ["localhost", "127.0.0.1", "::1"].includes(parsedWebhook.hostname);
if (parsedWebhook.protocol !== "https:" && !localHttp) {
  throw new Error("The notification webhook must use HTTPS outside localhost");
}

const databaseHostname = new URL(databaseUrl).hostname.toLowerCase();
const isLocalDatabase = ["localhost", "127.0.0.1", "::1", "postgres"].includes(
  databaseHostname,
);
const sql = postgres(databaseUrl, {
  connect_timeout: 10,
  idle_timeout: 5,
  max: 1,
  prepare: false,
  ssl: isLocalDatabase
    ? false
    : certificate
      ? {
          ca: Buffer.from(certificate, "base64").toString("utf8"),
          rejectUnauthorized: true,
          servername: databaseHostname,
        }
      : "require",
});

async function currentWorkCount() {
  const [row] = await sql.unsafe(`
    select count(*)::integer as count
    from public.notification_outbox
    where status in ('queued', 'processing')
      and public.notification_is_current(notification_outbox)
  `);
  return row.count;
}

try {
  await sql`select public.enqueue_employee_birthday_notifications()`;
  const before = await currentWorkCount();
  if (before !== 0) {
    throw new Error(
      `Refusing a no-email smoke test while ${before} current notification job(s) exist`,
    );
  }

  const response = await fetch(parsedWebhook, {
    body: JSON.stringify({ event: "notification_outbox.ready" }),
    headers: {
      Authorization: `Bearer ${notificationSecret}`,
      "Content-Type": "application/json",
    },
    method: "POST",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`Notification webhook returned HTTP ${response.status}`);
  }

  const after = await currentWorkCount();
  if (after !== 0) {
    throw new Error("The empty-outbox webhook smoke left unexpected work");
  }
  console.log(
    JSON.stringify({ currentJobs: 0, webhookStatus: response.status }),
  );
} finally {
  await sql.end();
}
