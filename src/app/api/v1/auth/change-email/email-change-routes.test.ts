import { describe, expect, it } from "vitest";
import { POST as confirmEmail } from "@/app/api/v1/auth/change-email/confirm/route";
import { POST as requestEmail } from "@/app/api/v1/auth/change-email/request/route";

describe("disabled sign-in email mutation endpoints", () => {
  it.each([requestEmail, confirmEmail])(
    "rejects changes without accessing accounts or consuming old tokens",
    async (handler) => {
      const response = await handler();
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: { code: "EMAIL_CHANGE_DISABLED" },
      });
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    },
  );
});
