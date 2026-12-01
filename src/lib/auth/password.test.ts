import { describe, expect, it } from "vitest";

import {
  hashPassword,
  PasswordPolicyError,
  validatePassword,
  verifyPassword,
} from "@/lib/auth/password";

describe("password security", () => {
  it("hashes passwords with independent salts and verifies them", async () => {
    const first = await hashPassword("A secure passphrase");
    const second = await hashPassword("A secure passphrase");

    expect(first.salt).not.toBe(second.salt);
    expect(first.hash).not.toBe(second.hash);
    expect(await verifyPassword("A secure passphrase", first)).toBe(true);
    expect(await verifyPassword("A different passphrase", first)).toBe(false);
  });

  it("enforces the 12-character minimum", async () => {
    expect(validatePassword("short")).toBe(false);
    expect(validatePassword("twelve-chars")).toBe(true);
    await expect(hashPassword("short")).rejects.toBeInstanceOf(
      PasswordPolicyError,
    );
  });
});
