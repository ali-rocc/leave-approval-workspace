import { createHmac, timingSafeEqual } from "node:crypto";

const signaturePattern = /^sha256=([a-f0-9]{64})$/;

interface VerifyIngestionSignatureInput {
  body: string;
  now?: number;
  secret: string;
  signature: string | null;
  timestamp: string | null;
  toleranceMs?: number;
}

export function verifyIngestionSignature({
  body,
  now = Date.now(),
  secret,
  signature,
  timestamp,
  toleranceMs = 5 * 60 * 1_000,
}: VerifyIngestionSignatureInput): boolean {
  if (!timestamp || !signature) {
    return false;
  }

  const timestampMs = Date.parse(timestamp);
  if (Number.isNaN(timestampMs) || Math.abs(now - timestampMs) > toleranceMs) {
    return false;
  }

  const signatureMatch = signaturePattern.exec(signature);
  if (!signatureMatch?.[1]) {
    return false;
  }

  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${body}`, "utf8")
    .digest();
  const supplied = Buffer.from(signatureMatch[1], "hex");

  return (
    supplied.length === expected.length && timingSafeEqual(supplied, expected)
  );
}
