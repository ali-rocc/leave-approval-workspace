import { describe, expect, it } from "vitest";

import { isAllowedNotificationWebhookUrl } from "@/lib/config/notification-webhook-url";

describe("notification webhook URL policy", () => {
  it("requires a public HTTPS production webhook", () => {
    expect(
      isAllowedNotificationWebhookUrl(
        "https://automation.company.com/webhook/leave-notifications",
        "production",
      ),
    ).toBe(true);
    expect(
      isAllowedNotificationWebhookUrl(
        "https://automation.company.com/webhook-test/leave-notifications",
        "production",
      ),
    ).toBe(false);
    expect(
      isAllowedNotificationWebhookUrl(
        "http://127.0.0.1:5678/webhook/leave-notifications",
        "production",
      ),
    ).toBe(false);
    expect(
      isAllowedNotificationWebhookUrl(
        "https://automation.example.test/webhook/leave-notifications",
        "production",
      ),
    ).toBe(false);
  });

  it("allows a loopback HTTP webhook only for development and tests", () => {
    expect(
      isAllowedNotificationWebhookUrl(
        "http://127.0.0.1:5678/webhook/leave-notifications",
        "development",
      ),
    ).toBe(true);
    expect(
      isAllowedNotificationWebhookUrl(
        "http://automation.internal/webhook/leave-notifications",
        "development",
      ),
    ).toBe(false);
  });

  it("allows only the internal n8n service for an explicit local Docker stack", () => {
    expect(
      isAllowedNotificationWebhookUrl(
        "http://n8n:5678/webhook/leave-notifications",
        "production",
        true,
      ),
    ).toBe(true);
    expect(
      isAllowedNotificationWebhookUrl(
        "http://other-service:5678/webhook/leave-notifications",
        "production",
        true,
      ),
    ).toBe(false);
  });
});
