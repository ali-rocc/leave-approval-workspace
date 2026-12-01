import { describe, expect, it } from "vitest";

import { loginContextFor } from "@/app/login/login-context";

describe("loginContextFor", () => {
  it("explains that email confirmation requires the existing credentials", () => {
    const copy = loginContextFor("/confirm-email");

    expect(copy.heading).toBe("Sign in to confirm your email change");
    expect(copy.emailLabel).toContain("Current sign-in email");
    expect(copy.description).toContain("current (old) sign-in email");
    expect(copy.description).toContain("new email will not work");
    expect(copy.invalidCredentials).not.toContain("exists");
  });

  it("keeps the standard login presentation for other safe return paths", () => {
    expect(loginContextFor(null).heading).toBe("Welcome back");
    expect(loginContextFor("/requests").emailLabel).toBe("Email address");
  });
});
