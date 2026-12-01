import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCalendarSettings: vi.fn(),
  getDatabase: vi.fn(() => ({ kind: "database" })),
  requirePageSession: vi.fn(),
}));

vi.mock("@/app/account/account-client", () => ({
  AccountClient: vi.fn(() => null),
}));
vi.mock("@/lib/auth/server", () => ({
  requirePageSession: mocks.requirePageSession,
}));
vi.mock("@/lib/database/calendar-repository", () => ({
  getCalendarSettings: mocks.getCalendarSettings,
}));
vi.mock("@/lib/database/client", () => ({
  getDatabase: mocks.getDatabase,
}));

import AccountPage from "@/app/account/page";

describe("account page access", () => {
  it.each(["viewer", "manager", "hr_manager", "director"] as const)(
    "allows a signed-in %s to view their account email",
    async (role) => {
      mocks.requirePageSession.mockResolvedValue({
        user: {
          displayName: "Sample User",
          email: `${role}@example.test`,
          id: `${role}-1`,
          mustChangePassword: false,
          role,
        },
      });
      mocks.getCalendarSettings.mockResolvedValue({
        general: { clinicName: "Leave Approval Workspace" },
      });

      const page = await AccountPage();

      expect(mocks.requirePageSession).toHaveBeenLastCalledWith(
        undefined,
        "/account",
      );
      expect(page.props.user).toMatchObject({
        email: `${role}@example.test`,
        role,
      });
    },
  );
});
