import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";

// Deliberately fixed local endpoints. This worker has no SMTP/Gmail transport.
const app = "http://app:3000";
const mailpit = "http://mailpit:8025";
const clean = (value) => String(value ?? "").replace(/[\r\n]/gu, " ");
const escape = (value) =>
  clean(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

export function captureMessage(job) {
  if (!/^[a-f0-9-]{36}$/iu.test(job.id))
    throw new Error("Invalid test notification ID");
  const banner = `<p style="padding:12px;background:#eff6ff;color:#1e3a5f;font:14px Arial">TEST CAPTURE ONLY — intended for ${escape(job.recipientDisplayName)} (${escape(job.recipientEmail)}). No message was delivered to this address.</p>`;
  return {
    From: { Email: "calendar@supabase-test.invalid", Name: "Calendar test" },
    To: [
      {
        Email: `capture+${job.id}@supabase-test.invalid`,
        Name: clean(job.recipientDisplayName),
      },
    ],
    Subject: `[TEST] ${clean(job.subject)}`,
    Text: `TEST CAPTURE ONLY\nIntended recipient: ${clean(job.recipientDisplayName)} (${clean(job.recipientEmail)})\nNo message was delivered to that address.\n\n${job.text}`,
    HTML: /<body\b[^>]*>/iu.test(job.html)
      ? job.html.replace(/<body\b[^>]*>/iu, (match) => match + banner)
      : banner + job.html,
    Headers: {
      "Message-ID": `<supabase-test-${job.id}@supabase-test.invalid>`,
      "X-Test-Notification-ID": job.id,
      "X-Original-To": clean(job.recipientEmail),
    },
    Tags: ["supabase-test", clean(job.eventType)],
  };
}

export async function captureBatch(secret, fetcher = fetch) {
  const post = async (url, body, authenticated) => {
    const response = await fetcher(url, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        ...(authenticated ? { Authorization: `Bearer ${secret}` } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok)
      throw new Error(`Test mail capture HTTP ${response.status}`);
    return response.json();
  };
  const claimed = await post(
    `${app}/api/v1/integrations/n8n/notifications/claim`,
    { limit: 5, workerId: "supabase-test-mailpit", leaseSeconds: 300 },
    true,
  );
  let captured = 0;
  for (const job of claimed.data.jobs) {
    const stored = await post(
      `${mailpit}/api/v1/send`,
      captureMessage(job),
      false,
    );
    if (typeof stored.ID !== "string" || !stored.ID)
      throw new Error("Mailpit did not confirm capture");
    // Acknowledge only after Mailpit has stored the email. A failed attempt keeps
    // its lease for retry; Mailpit deduplicates the deterministic Message-ID.
    const ack = await post(
      `${app}/api/v1/integrations/n8n/notifications/${job.id}/ack`,
      { leaseToken: job.leaseToken, providerMessageId: `mailpit:${stored.ID}` },
      true,
    );
    if (!ack.data?.acknowledged)
      throw new Error("Test notification acknowledgement failed");
    captured++;
  }
  return captured;
}

function start() {
  const secret = process.env.N8N_NOTIFICATION_SECRET;
  if (
    process.env.SUPABASE_TEST_MAIL_CAPTURE !== "true" ||
    !/^[a-f0-9]{64}$/u.test(secret ?? "") ||
    !process.env.SUPABASE_TEST_PROJECT_REF ||
    process.env.SUPABASE_TEST_PROJECT_REF ===
      process.env.SUPABASE_SOURCE_PROJECT_REF
  )
    throw new Error("Test mail capture configuration is invalid");
  let running = false;
  const wake = async () => {
    if (running) return;
    running = true;
    try {
      for (let batch = 0; batch < 5; batch++)
        if ((await captureBatch(secret)) < 5) break;
    } catch {
      console.warn(
        "Test Mailpit capture deferred; the local worker will retry.",
      );
    } finally {
      running = false;
    }
  };
  const server = createServer((req, res) => {
    req.resume();
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200).end("ok");
      return;
    }
    if (
      req.method !== "POST" ||
      req.url !== "/webhook/test-mailpit-notifications"
    ) {
      res.writeHead(404).end();
      return;
    }
    const actual = Buffer.from(req.headers.authorization ?? "");
    const expected = Buffer.from(`Bearer ${secret}`);
    if (
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    ) {
      res.writeHead(401).end();
      return;
    }
    res.writeHead(202).end();
    void wake();
  });
  server.listen(5678, "0.0.0.0");
  const timer = setInterval(() => void wake(), 10000);
  void wake();
  for (const signal of ["SIGTERM", "SIGINT"])
    process.on(signal, () => {
      clearInterval(timer);
      server.close(() => process.exit(0));
    });
  console.log(
    "Test notifications are captured in Mailpit; all delivery addresses are rewritten to .invalid.",
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  start();
