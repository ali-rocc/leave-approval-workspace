import { createHash, createHmac, hkdfSync } from "node:crypto";

const KEY_DERIVATION_SALT = Buffer.from(
  "leave-excuse-calendar/email-change/key/v1",
  "utf8",
);
const KEY_DERIVATION_INFO = Buffer.from("confirmation-token", "utf8");
const TOKEN_CONTEXT = "leave-excuse-calendar/email-change/token/v1\0";

export const EMAIL_CHANGE_TOKEN_TTL_MS = 30 * 60 * 1_000;
export const EMAIL_CHANGE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function deriveKey(notificationSecret: string): Buffer {
  const secret = notificationSecret.trim();
  if (Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("N8N_NOTIFICATION_SECRET must contain at least 32 bytes");
  }
  return Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(secret, "utf8"),
      KEY_DERIVATION_SALT,
      KEY_DERIVATION_INFO,
      32,
    ),
  );
}

/**
 * Derive a retry-stable, opaque 32-byte token without persisting it. The
 * request id is random and the server-side delivery key is domain-separated
 * from bearer authentication use of the same deployment secret.
 */
export function deriveEmailChangeToken(
  input: { newEmail: string; requestId: string; userId: string },
  notificationSecret: string,
): string {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      input.requestId,
    )
  ) {
    throw new TypeError("Email-change request id must be a UUID v4");
  }
  return createHmac("sha256", deriveKey(notificationSecret))
    .update(
      `${TOKEN_CONTEXT}${input.requestId}\0${input.userId}\0${input.newEmail}`,
      "utf8",
    )
    .digest("base64url");
}

export function hashEmailChangeToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function getEmailChangeTokenSecret(): string {
  const secret = process.env.N8N_NOTIFICATION_SECRET ?? "";
  // Validate now so a deployment error fails closed before a pending request
  // or unusable notification job is committed.
  deriveKey(secret);
  return secret.trim();
}
