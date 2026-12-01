import process from "node:process";

const notificationSecret = process.env.N8N_NOTIFICATION_SECRET?.trim();
const webhookUrl = process.env.N8N_NOTIFICATION_WEBHOOK_URL?.trim();
if (!notificationSecret || !webhookUrl) {
  throw new Error(
    "N8N_NOTIFICATION_SECRET and N8N_NOTIFICATION_WEBHOOK_URL are required",
  );
}
if (notificationSecret.length < 32) {
  throw new Error(
    "N8N_NOTIFICATION_SECRET must contain at least 32 characters",
  );
}

const response = await fetch(new URL(webhookUrl), {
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

console.log(JSON.stringify({ webhookStatus: response.status }));
