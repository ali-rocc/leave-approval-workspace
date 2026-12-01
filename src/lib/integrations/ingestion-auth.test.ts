import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { verifyIngestionSignature } from "@/lib/integrations/ingestion-auth";

const secret = "test-secret-with-at-least-thirty-two-characters";
const timestamp = "2026-07-22T15:05:51.000Z";
const body = '{"example":true}';

function sign(value: string, signedAt = timestamp): string {
  return `sha256=${createHmac("sha256", secret)
    .update(`${signedAt}.${value}`, "utf8")
    .digest("hex")}`;
}

describe("ingestion signature verification", () => {
  it("accepts an exact, current HMAC signature", () => {
    expect(
      verifyIngestionSignature({
        body,
        now: Date.parse(timestamp),
        secret,
        signature: sign(body),
        timestamp,
      }),
    ).toBe(true);
  });

  it("rejects changed bodies and stale timestamps", () => {
    expect(
      verifyIngestionSignature({
        body: '{"example":false}',
        now: Date.parse(timestamp),
        secret,
        signature: sign(body),
        timestamp,
      }),
    ).toBe(false);
    expect(
      verifyIngestionSignature({
        body,
        now: Date.parse(timestamp) + 5 * 60 * 1_000 + 1,
        secret,
        signature: sign(body),
        timestamp,
      }),
    ).toBe(false);
  });
});
