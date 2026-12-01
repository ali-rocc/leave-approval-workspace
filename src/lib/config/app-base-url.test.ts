import { describe, expect, it } from "vitest";

import { isAllowedAppBaseUrl } from "@/lib/config/app-base-url";

describe("application base URL policy", () => {
  it.each([
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://10.0.0.20:3000",
    "http://172.16.0.20:3000",
    "http://172.31.255.20:3000",
    "http://192.168.1.100:3000",
  ])("allows a local development origin: %s", (value) => {
    expect(isAllowedAppBaseUrl(value, "development")).toBe(true);
  });

  it.each([
    "http://192.168.1.100:3000",
    "http://localhost:3000",
    "http://203.0.113.10:3000",
  ])("rejects plain HTTP in production: %s", (value) => {
    expect(isAllowedAppBaseUrl(value, "production")).toBe(false);
  });

  it("fails closed for an unknown runtime environment", () => {
    expect(isAllowedAppBaseUrl("http://192.168.1.100:3000", undefined)).toBe(
      false,
    );
  });

  it("allows canonical HTTPS origins in every environment", () => {
    expect(isAllowedAppBaseUrl("https://leave.company.com", "production")).toBe(
      true,
    );
  });

  it.each([
    "https://leave.example.test",
    "https://leave.example.com",
    "https://localhost",
    "https://192.168.1.100",
  ])("rejects a reserved HTTPS production origin: %s", (value) => {
    expect(isAllowedAppBaseUrl(value, "production")).toBe(false);
  });

  it.each([
    "http://0.0.0.0:3000",
    "http://169.254.1.10:3000",
    "http://172.15.255.20:3000",
    "http://172.32.0.20:3000",
    "http://203.0.113.10:3000",
    "http://example.test",
    "ftp://192.168.1.100",
    "https://user:password@example.test",
    "https://example.test/app",
    "https://example.test/?query=yes",
    "https://example.test/#fragment",
  ])("rejects an untrusted or non-origin value: %s", (value) => {
    expect(isAllowedAppBaseUrl(value, "development")).toBe(false);
  });
});
