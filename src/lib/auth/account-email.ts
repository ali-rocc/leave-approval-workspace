import { domainToASCII } from "node:url";

import {
  isDisposableDomain,
  isListLoaded,
  preload,
} from "@visulima/disposable-email-domains";
import { z } from "zod";

/**
 * Small, reviewed overlay for high-confidence disposable providers that are
 * absent from (or could regress out of) the packaged denylist. Keep this list
 * domain-based: matching words such as "temp" or "mail" would reject many
 * legitimate business addresses.
 */
const LOCAL_DISPOSABLE_EMAIL_DOMAINS = new Set([
  "temp-mail.com",
  "temp-mail.org",
  "tempmail.com",
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
  "yopmail.org",
]);

export class DisposableEmailAddressError extends Error {
  constructor() {
    super("Temporary or disposable email addresses are not allowed");
    this.name = "DisposableEmailAddressError";
  }
}

export class EmailDomainValidationUnavailableError extends Error {
  constructor() {
    super("Email-domain validation is temporarily unavailable");
    this.name = "EmailDomainValidationUnavailableError";
  }
}

/**
 * Canonicalize account identities before validation or persistence.
 *
 * Account local-parts are deliberately ASCII-only because the authentication
 * and notification stack has not negotiated SMTPUTF8 support. Domains are
 * converted to their IDNA ASCII representation to prevent visually different
 * Unicode spellings from bypassing uniqueness and disposable-domain checks.
 */
export function normalizeAccountEmail(value: string): string | null {
  const trimmed = value.trim().normalize("NFKC");
  const separator = trimmed.lastIndexOf("@");
  if (
    separator <= 0 ||
    separator !== trimmed.indexOf("@") ||
    separator === trimmed.length - 1
  ) {
    return null;
  }

  const local = trimmed.slice(0, separator).toLowerCase();
  const unicodeDomain = trimmed.slice(separator + 1).replace(/\.$/, "");
  if (!/^[\x21-\x7e]+$/.test(local) || local.length > 64) return null;
  const domain = domainToASCII(unicodeDomain).toLowerCase();
  if (!domain || domain.length > 253) return null;

  const normalized = `${local}@${domain}`;
  return normalized.length <= 254 ? normalized : null;
}

export const accountEmailSchema = z
  .string()
  .trim()
  .min(3)
  .max(254)
  .transform((value, context) => {
    const normalized = normalizeAccountEmail(value);
    if (!normalized) {
      context.addIssue({
        code: "custom",
        message: "A valid email address is required",
      });
      return z.NEVER;
    }
    return normalized;
  })
  .pipe(z.email().max(254));

function matchesDomainOrSubdomain(
  domain: string,
  blockedDomain: string,
): boolean {
  return domain === blockedDomain || domain.endsWith(`.${blockedDomain}`);
}

function normalizedEmailDomain(email: string): string | null {
  const normalized = normalizeAccountEmail(email);
  return normalized ? normalized.slice(normalized.lastIndexOf("@") + 1) : null;
}

/**
 * Synchronous policy check used inside email-change transactions after the
 * packaged denylist has been preloaded. Invalid legacy values fail closed.
 */
export function isDisposableAccountEmail(email: string): boolean {
  const domain = normalizedEmailDomain(email);
  if (!domain) return true;
  if (
    [...LOCAL_DISPOSABLE_EMAIL_DOMAINS].some((blockedDomain) =>
      matchesDomainOrSubdomain(domain, blockedDomain),
    )
  ) {
    return true;
  }
  return isListLoaded() && isDisposableDomain(domain);
}

export async function preloadAccountEmailPolicy(): Promise<void> {
  await preload();
  if (!isListLoaded()) {
    throw new EmailDomainValidationUnavailableError();
  }
}

/** Fail closed if the packaged domain list cannot be loaded in production. */
export async function assertPermanentAccountEmail(
  email: string,
): Promise<void> {
  const normalized = normalizeAccountEmail(email);
  if (!normalized) throw new TypeError("A valid email address is required");
  const domain = normalized.slice(normalized.lastIndexOf("@") + 1);
  if (
    [...LOCAL_DISPOSABLE_EMAIL_DOMAINS].some((blockedDomain) =>
      matchesDomainOrSubdomain(domain, blockedDomain),
    )
  ) {
    throw new DisposableEmailAddressError();
  }
  await preloadAccountEmailPolicy();
  if (isDisposableDomain(domain)) throw new DisposableEmailAddressError();
}
