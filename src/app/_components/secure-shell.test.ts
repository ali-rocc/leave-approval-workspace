import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }),
}));

import { SecureSidebar, userRoleLabel } from "@/app/_components/secure-shell";

describe("secure sidebar role navigation", () => {
  it("shows employee balances, but not private requests, to a viewer", () => {
    const markup = renderToStaticMarkup(
      createElement(SecureSidebar, {
        active: "calendar",
        user: {
          email: "viewer@example.test",
          id: "viewer-1",
          mustChangePassword: false,
          name: "Sample Viewer",
          role: "viewer",
        },
      }),
    );

    expect(markup).toContain("calendar-mark.svg");
    expect(markup).toContain('href="/annual-leave"');
    expect(markup).toContain('href="/excuse-balances"');
    expect(markup).not.toContain('href="/requests"');
    expect(markup).not.toContain('href="/leave-registry"');
    expect(markup).not.toContain('href="/people"');
    expect(markup).not.toContain('href="/settings"');
  });

  it("marks the excuse balance workspace as the active navigation item", () => {
    const markup = renderToStaticMarkup(
      createElement(SecureSidebar, {
        active: "excuse_balances",
        user: {
          email: "manager@example.test",
          id: "manager-1",
          mustChangePassword: false,
          name: "Sample Manager",
          role: "manager",
        },
      }),
    );

    const activeLink = markup.match(
      /<a\b[^>]*href="\/excuse-balances"[^>]*>/u,
    )?.[0];
    expect(activeLink).toContain('class="active"');
    expect(activeLink).toContain('aria-current="page"');
  });

  it("uses operational labels for workflow roles", () => {
    expect(userRoleLabel("manager")).toBe("Direct Supervisor");
    expect(userRoleLabel("hr_manager")).toBe("HR Manager");
    expect(userRoleLabel("director")).toBe("Medical Director");
  });

  it("gives HR access to employee management without director settings", () => {
    const markup = renderToStaticMarkup(
      createElement(SecureSidebar, {
        active: "requests",
        user: {
          email: "hr@example.test",
          id: "hr-manager-1",
          mustChangePassword: false,
          name: "Sample HR Manager",
          role: "hr_manager",
        },
      }),
    );

    const activeLink = markup.match(/<a\b[^>]*href="\/requests"[^>]*>/u)?.[0];
    expect(activeLink).toContain('aria-current="page"');
    expect(markup).toContain('href="/leave-registry"');
    expect(markup).toContain('href="/annual-leave"');
    expect(markup).toContain('href="/excuse-balances"');
    expect(markup).toContain('href="/people"');
    expect(markup).not.toContain("Settings");
  });

  it("gives directors separate employee and settings destinations", () => {
    const markup = renderToStaticMarkup(
      createElement(SecureSidebar, {
        active: "people",
        user: {
          id: "director",
          email: "director@example.test",
          name: "Test Director",
          role: "director",
          mustChangePassword: false,
        },
      }),
    );
    expect(markup).toContain('href="/people"');
    expect(markup).toContain('href="/settings"');
    expect(markup.match(/<a\b[^>]*href="\/people"[^>]*>/u)?.[0]).toContain(
      'aria-current="page"',
    );
    expect(markup).toContain('aria-controls="workspace-navigation"');
  });
});
