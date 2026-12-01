import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { wakeNotificationDelivery } from "@/lib/integrations/notification-webhook";

const configuredEnvironment = {
  N8N_NOTIFICATION_SECRET: "n".repeat(32),
  N8N_NOTIFICATION_WEBHOOK_URL:
    "https://automation.example.test/webhook/notification-ready",
};

describe("notification webhook wake-up", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does nothing when the webhook is not fully configured", async () => {
    const fetch = vi.fn();

    await expect(
      wakeNotificationDelivery({ environment: {}, fetch }),
    ).resolves.toEqual({ kind: "disabled" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("posts only a non-private outbox-ready event with bearer authentication", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 200 }));

    await expect(
      wakeNotificationDelivery({
        environment: configuredEnvironment,
        fetch,
      }),
    ).resolves.toEqual({ kind: "delivered" });

    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      "https://automation.example.test/webhook/notification-ready",
    );
    expect(init).toMatchObject({
      body: JSON.stringify({ event: "notification_outbox.ready" }),
      headers: {
        Authorization: `Bearer ${configuredEnvironment.N8N_NOTIFICATION_SECRET}`,
        "Content-Type": "application/json",
      },
      method: "POST",
    });
    expect(JSON.parse(String(init.body))).toEqual({
      event: "notification_outbox.ready",
    });
  });

  it.each([
    [
      "a short secret",
      {
        ...configuredEnvironment,
        N8N_NOTIFICATION_SECRET: "too-short",
      },
    ],
    [
      "non-local HTTP",
      {
        ...configuredEnvironment,
        N8N_NOTIFICATION_WEBHOOK_URL:
          "http://automation.example.test/webhook/notification-ready",
      },
    ],
  ])("rejects %s as invalid configuration", async (_label, environment) => {
    const fetch = vi.fn();
    const warning = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);

    await expect(
      wakeNotificationDelivery({ environment, fetch }),
    ).resolves.toEqual({ kind: "failed" });
    expect(fetch).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(
      "Notification webhook wake skipped: invalid configuration",
    );
  });

  it("allows HTTP for a loopback development webhook", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 200 }));

    await expect(
      wakeNotificationDelivery({
        environment: {
          ...configuredEnvironment,
          N8N_NOTIFICATION_WEBHOOK_URL:
            "http://127.0.0.1:5678/webhook/notification-ready",
        },
        fetch,
        nodeEnvironment: "development",
      }),
    ).resolves.toEqual({ kind: "delivered" });
  });

  it("rejects a loopback webhook in production", async () => {
    const fetch = vi.fn();
    const warning = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);

    await expect(
      wakeNotificationDelivery({
        environment: {
          ...configuredEnvironment,
          N8N_NOTIFICATION_WEBHOOK_URL:
            "http://127.0.0.1:5678/webhook/notification-ready",
        },
        fetch,
        nodeEnvironment: "production",
      }),
    ).resolves.toEqual({ kind: "failed" });
    expect(fetch).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(
      "Notification webhook wake skipped: invalid configuration",
    );
  });

  it.each([
    [
      "an HTTP error",
      vi.fn().mockResolvedValue(new Response(null, { status: 500 })),
    ],
    ["a network error", vi.fn().mockRejectedValue(new Error("offline"))],
  ])("contains %s without throwing", async (_label, fetch) => {
    const warning = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);

    await expect(
      wakeNotificationDelivery({
        environment: configuredEnvironment,
        fetch,
      }),
    ).resolves.toEqual({ kind: "failed" });
    expect(warning).toHaveBeenCalledWith("Notification webhook wake failed");
  });

  it("aborts and returns after a short timeout", async () => {
    const warning = vi
      .spyOn(console, "warn")
      .mockImplementation(() => undefined);
    let signal: AbortSignal | undefined;
    const fetch = vi.fn((_url: string | URL | Request, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>(() => undefined);
    });

    await expect(
      wakeNotificationDelivery({
        environment: configuredEnvironment,
        fetch,
        timeoutMs: 5,
      }),
    ).resolves.toEqual({ kind: "timed_out" });
    expect(signal?.aborted).toBe(true);
    expect(warning).toHaveBeenCalledWith("Notification webhook wake timed out");
  });
});
