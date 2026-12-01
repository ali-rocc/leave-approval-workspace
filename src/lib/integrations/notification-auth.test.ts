import { describe, expect, it } from "vitest";

import { verifyNotificationBearer } from "@/lib/integrations/notification-auth";

describe("verifyNotificationBearer", () => {
  const secret = "n".repeat(40);

  it("accepts the exact scoped bearer credential", () => {
    expect(verifyNotificationBearer(`Bearer ${secret}`, secret)).toBe(true);
  });

  it.each([
    null,
    "",
    secret,
    `Basic ${secret}`,
    `Bearer ${"x".repeat(40)}`,
    `Bearer ${secret} `,
  ])("rejects missing or different authorization: %s", (authorization) => {
    expect(verifyNotificationBearer(authorization, secret)).toBe(false);
  });
});
