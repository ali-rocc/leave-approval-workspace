import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCalendarSettings: vi.fn(),
  getDatabase: vi.fn(() => ({ kind: "database" })),
  requirePageSession: vi.fn(),
}));

vi.mock("@/app/excuse-balances/excuse-balance-workspace", () => ({
  ExcuseBalanceWorkspace: vi.fn(() => null),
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

import ExcuseBalancesPage from "@/app/excuse-balances/page";

describe("excuse balance page access", () => {
  it("allows viewers, supervisors, HR managers, and directors through the server page guard", async () => {
    mocks.requirePageSession.mockResolvedValue({
      user: {
        displayName: "Sample Viewer",
        email: "viewer@example.test",
        id: "viewer-1",
        mustChangePassword: false,
        role: "viewer",
      },
    });
    mocks.getCalendarSettings.mockResolvedValue({
      departments: [],
      general: { clinicName: "Leave Approval Workspace" },
    });

    const page = await ExcuseBalancesPage();

    expect(mocks.requirePageSession).toHaveBeenCalledWith(
      ["viewer", "manager", "hr_manager", "director"],
      "/excuse-balances",
    );
    expect(page.props.user).toMatchObject({
      id: "viewer-1",
      role: "viewer",
    });
  });
});
