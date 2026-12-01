import { describe, expect, it } from "vitest";

import {
  changePasswordPathFor,
  loginPathFor,
  safeReturnPath,
} from "./return-path";

describe("safe authentication return paths", () => {
  it("preserves an internal request confirmation link", () => {
    const nextPath = safeReturnPath("/requests?id=request-1&intent=reject");
    expect(nextPath).toBe("/requests?id=request-1&intent=reject");
    expect(loginPathFor(nextPath)).toBe(
      "/login?next=%2Frequests%3Fid%3Drequest-1%26intent%3Dreject",
    );
    expect(changePasswordPathFor(nextPath)).toContain("next=");
  });

  it.each([
    "https://attacker.example/requests",
    "//attacker.example/requests",
    "/\\attacker.example/requests",
    "/%2F%2Fattacker.example/requests",
    "/%5C%5Cattacker.example/requests",
    "requests?id=1",
    "/login",
    "",
  ])("rejects unsafe or looping target %s", (value) => {
    expect(safeReturnPath(value)).toBeNull();
  });
});
