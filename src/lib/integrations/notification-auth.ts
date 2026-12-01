import { createHash, timingSafeEqual } from "node:crypto";

/** Verify a scoped bearer credential without comparing secret text directly. */
export function verifyNotificationBearer(
  authorization: string | null,
  secret: string,
): boolean {
  if (!authorization?.startsWith("Bearer ")) return false;

  const supplied = createHash("sha256").update(authorization).digest();
  const expected = createHash("sha256").update(`Bearer ${secret}`).digest();
  return timingSafeEqual(supplied, expected);
}
