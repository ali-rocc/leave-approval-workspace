import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/lib/domain/auth";

const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_OPTIONS = {
  N: 16_384,
  maxmem: 64 * 1024 * 1024,
  p: 1,
  r: 8,
} as const;

export interface PasswordDigest {
  hash: string;
  salt: string;
}

export class PasswordPolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PasswordPolicyError";
  }
}

function derivePasswordKey(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      Buffer.from(salt, "base64url"),
      SCRYPT_KEY_LENGTH,
      SCRYPT_OPTIONS,
      (error, derivedKey) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(derivedKey);
      },
    );
  });
}

export function validatePassword(password: string): boolean {
  return (
    password.length >= PASSWORD_MIN_LENGTH &&
    password.length <= PASSWORD_MAX_LENGTH
  );
}

export function assertValidPassword(password: string): void {
  if (password.length < PASSWORD_MIN_LENGTH) {
    throw new PasswordPolicyError(
      `Password must be at least ${PASSWORD_MIN_LENGTH} characters`,
    );
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    throw new PasswordPolicyError("Password is too long");
  }
}

export async function hashPassword(password: string): Promise<PasswordDigest> {
  assertValidPassword(password);
  const salt = randomBytes(16).toString("base64url");
  const hash = (await derivePasswordKey(password, salt)).toString("base64url");
  return { hash, salt };
}

export async function verifyPassword(
  password: string,
  digest: PasswordDigest,
): Promise<boolean> {
  let expected: Buffer;
  try {
    expected = Buffer.from(digest.hash, "base64url");
  } catch {
    return false;
  }

  if (expected.length !== SCRYPT_KEY_LENGTH) {
    return false;
  }

  const supplied = await derivePasswordKey(password, digest.salt);
  return timingSafeEqual(supplied, expected);
}
