import { beforeEach, describe, expect, it, vi } from "vitest";
import ExcelJS from "exceljs";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  report: vi.fn(),
  balances: vi.fn(),
  database: {},
}));
vi.mock("@/lib/database/client", () => ({ getDatabase: () => mocks.database }));
vi.mock("@/lib/database/auth-repository", () => ({
  getSessionByToken: mocks.session,
}));
vi.mock("@/lib/database/postgres-approval-repository", () => ({
  getEmployeeRequestExportPostgres: mocks.report,
}));
vi.mock("@/lib/database/annual-leave-repository", () => ({
  listAnnualLeaveBalances: mocks.balances,
}));

import { GET } from "./[id]/export/route";
import { SESSION_COOKIE_NAME } from "@/lib/auth/http";

const request = () =>
  new Request("http://localhost/api/v1/employees/employee-1/export", {
    headers: { Cookie: `${SESSION_COOKIE_NAME}=session-token` },
  });
const context = { params: Promise.resolve({ id: "employee-1" }) };

describe("employee export authorization and response", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.session.mockResolvedValue(null);
    mocks.report.mockResolvedValue({
      employee: {
        id: "employee-1",
        displayName: "Test Employee",
        email: null,
        departmentName: "Nursing",
        isActive: true,
      },
      requests: [],
    });
    mocks.balances.mockResolvedValue([]);
  });
  it("requires a valid session", async () => {
    expect((await GET(request(), context)).status).toBe(401);
    expect(mocks.report).not.toHaveBeenCalled();
  });
  it.each(["manager", "viewer"])(
    "blocks %s even with a direct download URL",
    async (role) => {
      mocks.session.mockResolvedValue({
        user: { role, mustChangePassword: false },
      });
      expect((await GET(request(), context)).status).toBe(403);
      expect(mocks.report).not.toHaveBeenCalled();
    },
  );
  it("blocks accounts awaiting a password change", async () => {
    mocks.session.mockResolvedValue({
      user: { role: "director", mustChangePassword: true },
    });
    expect((await GET(request(), context)).status).toBe(403);
    expect(mocks.report).not.toHaveBeenCalled();
  });
  it.each(["director", "hr_manager"])(
    "allows %s to download a private XLSX",
    async (role) => {
      const user = { role, mustChangePassword: false };
      mocks.session.mockResolvedValue({ user });
      const response = await GET(request(), context);
      expect(response.status).toBe(200);
      expect(mocks.report).toHaveBeenCalledWith(
        mocks.database,
        user,
        "employee-1",
      );
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("content-disposition")).toContain(".xlsx");
      expect(response.headers.get("content-type")).toContain(
        "spreadsheetml.sheet",
      );
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(await response.arrayBuffer());
      expect(workbook.worksheets).toHaveLength(3);
    },
  );
  it("returns 404 for an unknown employee", async () => {
    mocks.session.mockResolvedValue({
      user: { role: "hr_manager", mustChangePassword: false },
    });
    mocks.report.mockResolvedValue(null);
    expect((await GET(request(), context)).status).toBe(404);
  });
});
