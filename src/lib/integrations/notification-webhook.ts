import "server-only";

import { getNotificationEnvironment } from "@/lib/config/env";
import { isAllowedNotificationWebhookUrl } from "@/lib/config/notification-webhook-url";

const DEFAULT_NOTIFICATION_WEBHOOK_TIMEOUT_MS = 1_500;

type FetchImplementation = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

interface NotificationWebhookDependencies {
  environment?: NotificationWebhookEnvironment;
  fetch?: FetchImplementation;
  nodeEnvironment?: string;
  timeoutMs?: number;
}

interface NotificationWebhookEnvironment {
  N8N_NOTIFICATION_SECRET?: string | undefined;
  N8N_NOTIFICATION_WEBHOOK_URL?: string | undefined;
}

export type NotificationWebhookWakeResult =
  | { kind: "delivered" }
  | { kind: "disabled" }
  | { kind: "failed" }
  | { kind: "timed_out" };

type WebhookConfiguration =
  | { kind: "configured"; secret: string; url: string }
  | { kind: "disabled" }
  | { kind: "invalid" };

function configuredWebhook(
  environment: NotificationWebhookEnvironment,
  nodeEnvironment: string | undefined,
  localDockerDeployment = false,
): WebhookConfiguration {
  const secret = environment.N8N_NOTIFICATION_SECRET?.trim();
  const value = environment.N8N_NOTIFICATION_WEBHOOK_URL?.trim();
  if (!secret && !value) return { kind: "disabled" };
  if (!secret || secret.length < 32 || !value) return { kind: "invalid" };

  if (
    !isAllowedNotificationWebhookUrl(
      value,
      nodeEnvironment,
      localDockerDeployment,
    )
  ) {
    return { kind: "invalid" };
  }
  return { kind: "configured", secret, url: new URL(value).toString() };
}

function warn(message: string): void {
  try {
    console.warn(message);
  } catch {
    // Observability must never affect the authoritative database mutation.
  }
}

/**
 * Best-effort wake-up for the n8n notification worker.
 *
 * The database outbox remains authoritative: this call carries no request or
 * employee details, and a delivery failure must never roll back or change the
 * result of the mutation that populated the outbox.
 */
export async function wakeNotificationDelivery(
  dependencies: NotificationWebhookDependencies = {},
): Promise<NotificationWebhookWakeResult> {
  try {
    return await wakeNotificationDeliveryInternal(dependencies);
  } catch {
    warn("Notification webhook wake failed");
    return { kind: "failed" };
  }
}

async function wakeNotificationDeliveryInternal(
  dependencies: NotificationWebhookDependencies,
): Promise<NotificationWebhookWakeResult> {
  const environment = dependencies.environment ?? getNotificationEnvironment();
  const configuration = configuredWebhook(
    environment,
    dependencies.nodeEnvironment ?? process.env.NODE_ENV,
    process.env.LOCAL_DOCKER_DEPLOYMENT === "true",
  );
  if (configuration.kind === "disabled") return { kind: "disabled" };
  if (configuration.kind === "invalid") {
    warn("Notification webhook wake skipped: invalid configuration");
    return { kind: "failed" };
  }

  const controller = new AbortController();
  const timeoutMs = Math.max(
    1,
    dependencies.timeoutMs ?? DEFAULT_NOTIFICATION_WEBHOOK_TIMEOUT_MS,
  );
  let timeout: ReturnType<typeof setTimeout> | undefined;

  const delivery = Promise.resolve()
    .then(() =>
      (dependencies.fetch ?? globalThis.fetch)(configuration.url, {
        body: JSON.stringify({ event: "notification_outbox.ready" }),
        headers: {
          Authorization: `Bearer ${configuration.secret}`,
          "Content-Type": "application/json",
        },
        method: "POST",
        signal: controller.signal,
      }),
    )
    .then(
      (response): NotificationWebhookWakeResult =>
        response.ok ? { kind: "delivered" } : { kind: "failed" },
      (): NotificationWebhookWakeResult => ({ kind: "failed" }),
    );

  const timedOut = new Promise<NotificationWebhookWakeResult>((resolve) => {
    timeout = setTimeout(() => {
      controller.abort();
      resolve({ kind: "timed_out" });
    }, timeoutMs);
  });

  try {
    const result = await Promise.race([delivery, timedOut]);
    if (result.kind === "failed") {
      warn("Notification webhook wake failed");
    } else if (result.kind === "timed_out") {
      warn("Notification webhook wake timed out");
    }
    return result;
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}
