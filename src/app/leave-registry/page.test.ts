import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requirePageSession: vi.fn(),
  listLeaveCategories: vi.fn(),
  listDepartments: vi.fn(),
  listApprovalRequests: vi
    .fn()
    .mockResolvedValue({ kind: "ok", requests: [], total: 0 }),
}));
vi.mock("@/lib/database/client", () => ({
  getDatabase: () => "test-database",
}));
vi.mock("@/lib/database/leave-category-repository", () => ({
  listLeaveCategories: mocks.listLeaveCategories,
}));
vi.mock("@/lib/database/department-repository", () => ({
  listDepartments: mocks.listDepartments,
}));
vi.mock("@/lib/database/approval-repository", () => ({
  listApprovalRequests: mocks.listApprovalRequests,
}));

vi.mock("@/app/leave-registry/leave-registry-client", async () => {
  const actual = await vi.importActual<
    typeof import("@/app/leave-registry/leave-registry-client")
  >("@/app/leave-registry/leave-registry-client");
  return { ...actual, LeaveRegistryClient: vi.fn(() => null) };
});
vi.mock("@/lib/auth/server", () => ({
  requirePageSession: mocks.requirePageSession,
}));

import LeaveRegistryPage from "@/app/leave-registry/page";

describe("Leave Registry page access", () => {
  it("reuses the Requests role boundary and passes URL filters", async () => {
    const departments = [
      { code: "quality_assurance", name: "Quality Assurance", isActive: true },
      { code: "old_team", name: "Old Team", isActive: false },
    ];
    mocks.listDepartments.mockResolvedValue(departments);
    mocks.listLeaveCategories.mockResolvedValue([
      { code: "training_leave", name: "Training Leave", isActive: true },
      { code: "old_category", name: "Old category", isActive: false },
      { code: "excuse", name: "Excuse", isActive: true },
    ]);
    mocks.requirePageSession.mockResolvedValue({
      user: {
        displayName: "Sample HR Manager",
        email: "hr@example.test",
        id: "hr-1",
        mustChangePassword: false,
        role: "hr_manager",
      },
    });

    const page = await LeaveRegistryPage({
      searchParams: Promise.resolve({ category: "sick_leave", year: "2026" }),
    });

    expect(mocks.requirePageSession).toHaveBeenCalledWith(
      ["manager", "hr_manager", "director"],
      "/leave-registry",
    );
    expect(page.props.initialFilters).toMatchObject({
      category: "sick_leave",
      year: "2026",
    });
    expect(page.props.categories).toEqual([
      { code: "training_leave", name: "Training Leave", isActive: true },
      { code: "old_category", name: "Old category", isActive: false },
    ]);
    expect(page.props.departments).toEqual(departments);
  });
});
