import { describe, expect, it, vi } from "vitest";
import type { PostgresClient } from "@/lib/database/postgres";
import {
  requestAccountEmailChange,
  confirmAccountEmailChange,
  AccountEmailChangeDisabledError,
} from "./email-change-repository";
describe("disabled account email changes", () => {
  it("rejects requests and old confirmation links without database writes", async () => {
    const database = vi.fn();
    await expect(
      requestAccountEmailChange(database as unknown as PostgresClient, {
        userId: "user",
        newEmail: "new@example.test",
        currentPassword: "password",
        notificationSecret: "secret",
      }),
    ).rejects.toBeInstanceOf(AccountEmailChangeDisabledError);
    await expect(
      confirmAccountEmailChange(
        database as unknown as PostgresClient,
        "user",
        "A".repeat(43),
      ),
    ).rejects.toBeInstanceOf(AccountEmailChangeDisabledError);
    expect(database).not.toHaveBeenCalled();
  });
});
