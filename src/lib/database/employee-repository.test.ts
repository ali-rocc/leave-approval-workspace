import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  AccountEmailChangeDisabledError,
  confirmAccountEmailChange,
  consumeEmailChangeConfirmationAttempt,
  requestAccountEmailChange,
} from "@/lib/database/email-change-repository";

let database: DatabaseSync;

beforeEach(() => {
  database = new DatabaseSync(":memory:");
});

afterEach(() => database.close());

describe("disabled account email-change repository", () => {
  it("rejects new email-change requests before touching the database", async () => {
    await expect(
      requestAccountEmailChange(database, {
        currentPassword: "not-used",
        newEmail: "new@example.com",
        notificationSecret: "not-used",
        userId: "user-1",
      }),
    ).rejects.toBeInstanceOf(AccountEmailChangeDisabledError);
  });

  it("rejects confirmation attempts before touching the database", async () => {
    await expect(
      confirmAccountEmailChange(
        database,
        "user-1",
        "A".repeat(43),
        new Date("2026-08-05T12:00:00.000Z"),
      ),
    ).rejects.toBeInstanceOf(AccountEmailChangeDisabledError);
  });

  it("does not record confirmation throttling for the disabled feature", () => {
    expect(() =>
      consumeEmailChangeConfirmationAttempt(database, "user-1"),
    ).toThrow(AccountEmailChangeDisabledError);
  });
});
