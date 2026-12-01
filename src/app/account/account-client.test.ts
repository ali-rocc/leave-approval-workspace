import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
import { AccountClient } from "@/app/account/account-client";

describe("administrator-managed sign-in email", () => {
  it("shows the current email without offering a change form", () => {
    const html = renderToStaticMarkup(
      createElement(AccountClient, {
        clinicName: "Test workspace",
        user: {
          id: "user",
          name: "Test User",
          email: "user@example.test",
          role: "viewer",
          mustChangePassword: false,
        },
      }),
    );
    expect(html).toContain("user@example.test");
    expect(html).toContain("Email changes are disabled");
    expect(html).not.toContain("<form");
  });
});
