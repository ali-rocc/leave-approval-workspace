import { describe, expect, it } from "vitest";

import { validateMutationOrigin } from "@/lib/auth/origin";

describe("mutation origin validation", () => {
  it("accepts an exact same-origin request", () => {
    const request = new Request("http://192.168.1.100:3000/api/v1/auth/login", {
      method: "POST",
      headers: {
        host: "192.168.1.100:3000",
        origin: "http://192.168.1.100:3000",
        "sec-fetch-site": "same-origin",
      },
    });

    expect(validateMutationOrigin(request)).toBe(true);
  });

  it("rejects missing, cross-site, and mismatched origins", () => {
    expect(
      validateMutationOrigin(
        new Request("http://clinic.local/api", { method: "POST" }),
      ),
    ).toBe(false);
    expect(
      validateMutationOrigin(
        new Request("http://clinic.local/api", {
          method: "POST",
          headers: {
            origin: "http://attacker.example",
            "sec-fetch-site": "cross-site",
          },
        }),
      ),
    ).toBe(false);
    expect(
      validateMutationOrigin(
        new Request("http://clinic.local/api", {
          method: "POST",
          headers: { origin: "http://different.local" },
        }),
      ),
    ).toBe(false);
  });

  it("honors reverse-proxy host and protocol headers", () => {
    const request = new Request("http://127.0.0.1:3000/api", {
      method: "POST",
      headers: {
        origin: "https://leave.clinic.example",
        "x-forwarded-host": "leave.clinic.example",
        "x-forwarded-proto": "https",
      },
    });

    expect(validateMutationOrigin(request)).toBe(true);
  });

  it("canonicalizes default ports and host casing from a trusted proxy", () => {
    const request = new Request("http://127.0.0.1/api/v1/settings/workflow", {
      method: "PATCH",
      headers: {
        origin: "https://leave.example",
        "sec-fetch-site": "same-origin",
        "x-forwarded-host": "LEAVE.EXAMPLE:443",
        "x-forwarded-proto": "https",
      },
    });

    expect(validateMutationOrigin(request)).toBe(true);
  });
});
