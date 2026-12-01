import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  listManagedDepartmentCodesPostgres: vi.fn(),
}));

vi.mock("@/lib/database/postgres-department-manager-repository", () => ({
  listManagedDepartmentCodesPostgres: mocks.listManagedDepartmentCodesPostgres,
}));

import { getCalendarAccessScope } from "@/lib/auth/calendar-access";
import type { AuthUser } from "@/lib/domain/auth";

const database = { kind: "database" } as never;

function user(role: AuthUser["role"]): AuthUser {
  return {
    displayName: `${role} account`,
    email: `${role}@example.test`,
    id: `${role}-1`,
    isActive: true,
    mustChangePassword: false,
    role,
  };
}

describe("server calendar access scope", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listManagedDepartmentCodesPostgres.mockResolvedValue([
      "dental_assistants",
      "sterilization",
      "radiology",
    ]);
  });

  it("loads every assigned department for a direct supervisor", async () => {
    const scope = await getCalendarAccessScope(database, user("manager"));

    expect(mocks.listManagedDepartmentCodesPostgres).toHaveBeenCalledWith(
      database,
      "manager-1",
    );
    expect(scope).toEqual({
      canViewCapacityDashboard: true,
      departmentCodes: ["dental_assistants", "radiology", "sterilization"],
    });
  });

  it.each(["hr_manager", "director", "viewer"] as const)(
    "does not query department assignments for %s",
    async (role) => {
      const scope = await getCalendarAccessScope(database, user(role));

      expect(mocks.listManagedDepartmentCodesPostgres).not.toHaveBeenCalled();
      expect(scope.departmentCodes).toBeNull();
      expect(scope.canViewCapacityDashboard).toBe(role !== "viewer");
    },
  );
});
