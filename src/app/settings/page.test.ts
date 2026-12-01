import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  settings: vi.fn(),
  database: vi.fn(() => ({})),
}));
vi.mock("@/lib/auth/server", () => ({ requirePageSession: mocks.guard }));
vi.mock("@/lib/database/client", () => ({ getDatabase: mocks.database }));
vi.mock("@/lib/database/calendar-repository", () => ({
  getCalendarSettings: mocks.settings,
}));
vi.mock("@/app/calendar-workspace", () => ({ CalendarWorkspace: () => null }));
vi.mock("@/app/people/people-workspace", () => ({
  PeopleWorkspace: () => null,
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));

import SettingsPage from "./page";
import PeoplePage from "../people/page";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.guard.mockResolvedValue({
    user: { id: "director", role: "director", displayName: "Test Director" },
  });
  mocks.settings.mockResolvedValue({
    general: { clinicName: "Test clinic" },
    departments: [],
  });
});

describe("dedicated administration pages", () => {
  it.each(["people", "settings"])(
    "checks the permitted roles for %s before reading settings",
    async (page) => {
      mocks.guard.mockRejectedValue(new Error("access denied"));
      await expect(
        page === "people"
          ? PeoplePage()
          : SettingsPage({ searchParams: Promise.resolve({}) }),
      ).rejects.toThrow("access denied");
      expect(mocks.guard).toHaveBeenCalledWith(
        page === "people" ? ["hr_manager", "director"] : ["director"],
        `/${page}`,
      );
      expect(mocks.database).not.toHaveBeenCalled();
      expect(mocks.settings).not.toHaveBeenCalled();
    },
  );
  it("opens the requested settings section without loading calendar events", async () => {
    const page = await SettingsPage({
      searchParams: Promise.resolve({ section: "limits" }),
    });
    expect(page.props).toMatchObject({
      settingsPage: true,
      initialSettingsTab: "limits",
      initialEvents: [],
    });
  });
  it("handles invalid or repeated section values", async () => {
    expect(
      (
        await SettingsPage({
          searchParams: Promise.resolve({ section: "unknown" }),
        })
      ).props.initialSettingsTab,
    ).toBe("general");
    expect(
      (
        await SettingsPage({
          searchParams: Promise.resolve({ section: ["users", "general"] }),
        })
      ).props.initialSettingsTab,
    ).toBe("users");
  });
  it("routes employee administration to the directory", async () => {
    await expect(
      SettingsPage({ searchParams: Promise.resolve({ section: "employees" }) }),
    ).rejects.toThrow("redirect:/people");
    expect(mocks.settings).not.toHaveBeenCalled();
  });
});
