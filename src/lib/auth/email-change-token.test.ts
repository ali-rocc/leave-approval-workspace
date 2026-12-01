import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  deriveEmailChangeToken,
  hashEmailChangeToken,
} from "@/lib/auth/email-change-token";

const secret = "s".repeat(64); // Synthetic HMAC key, never used by an installation.

describe("email-change confirmation tokens", () => {
  it("derives a stable opaque 32-byte token and stores a SHA-256 digest", () => {
    const input = {
      newEmail: "new@example.com",
      requestId: randomUUID(),
      userId: "user-1",
    };
    const first = deriveEmailChangeToken(input, secret);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(deriveEmailChangeToken(input, secret)).toBe(first);
    expect(hashEmailChangeToken(first)).toMatch(/^[a-f0-9]{64}$/);
    expect(hashEmailChangeToken(first)).not.toContain(first);
  });

  it("binds a token to its request, account, target address, and secret", () => {
    const base = {
      newEmail: "new@example.com",
      requestId: randomUUID(),
      userId: "user-1",
    };
    const token = deriveEmailChangeToken(base, secret);
    expect(
      deriveEmailChangeToken({ ...base, userId: "user-2" }, secret),
    ).not.toBe(token);
    expect(
      deriveEmailChangeToken(
        { ...base, newEmail: "other@example.com" },
        secret,
      ),
    ).not.toBe(token);
    expect(deriveEmailChangeToken(base, `${secret}!`)).not.toBe(token);
  });

  it("fails closed for a short deployment secret", () => {
    expect(() =>
      deriveEmailChangeToken(
        {
          newEmail: "new@example.com",
          requestId: randomUUID(),
          userId: "user-1",
        },
        "short",
      ),
    ).toThrow(/at least 32 bytes/);
  });
});
