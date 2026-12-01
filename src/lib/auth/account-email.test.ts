import { describe, expect, it } from "vitest";

import {
  DisposableEmailAddressError,
  accountEmailSchema,
  assertPermanentAccountEmail,
  normalizeAccountEmail,
} from "@/lib/auth/account-email";
import { updateUserInputSchema } from "@/lib/domain/auth";

describe("account email security", () => {
  it("normalizes case and internationalized domains before persistence", () => {
    expect(normalizeAccountEmail(" Synthetic@BÜCHER.example. ")).toBe(
      "synthetic@xn--bcher-kva.example",
    );
    expect(accountEmailSchema.parse("USER@EXAMPLE.COM")).toBe(
      "user@example.com",
    );
  });

  it("rejects malformed, multiple-at, and non-ASCII local parts", () => {
    for (const value of [
      "missing-domain@",
      "two@@example.com",
      "üser@example.com",
      "name@invalid domain.example",
    ]) {
      expect(accountEmailSchema.safeParse(value).success).toBe(false);
    }
  });

  it("blocks packaged and locally overlaid disposable providers", async () => {
    for (const email of [
      "synthetic-policy-test@mailinator.com",
      "synthetic-policy-test@yopmail.com",
      "synthetic-policy-test@yopmail.fr",
      "synthetic-policy-test@yopmail.net",
      "synthetic-policy-test@tempmail.com",
      "synthetic-policy-test@temp-mail.org",
    ]) {
      await expect(assertPermanentAccountEmail(email)).rejects.toBeInstanceOf(
        DisposableEmailAddressError,
      );
    }
  });

  it("blocks subdomains without broad provider-name matching", async () => {
    for (const email of [
      "synthetic-policy-test@sub.mailinator.com",
      "synthetic-policy-test@inbox.yopmail.com",
      "synthetic-policy-test@sub.tempmail.com",
      "synthetic-policy-test@inbox.temp-mail.org",
    ]) {
      await expect(assertPermanentAccountEmail(email)).rejects.toBeInstanceOf(
        DisposableEmailAddressError,
      );
    }

    for (const email of [
      "synthetic-policy-test@gmail.com",
      "synthetic-policy-test@outlook.com",
      "synthetic-policy-test@yahoo.com",
      "synthetic-policy-test@ymail.com",
      "tempmail-team@example.com",
    ]) {
      await expect(assertPermanentAccountEmail(email)).resolves.toBeUndefined();
    }
  });

  it("does not allow the director account API to bypass verification", () => {
    expect(
      updateUserInputSchema.safeParse({ email: "replacement@example.com" })
        .success,
    ).toBe(false);
  });
});
