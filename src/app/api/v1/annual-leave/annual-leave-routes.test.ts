import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  adjustAnnualLeaveBalance: vi.fn(),
  getAnnualLeaveEmployeeDetail: vi.fn(),
  getDatabase: vi.fn(() => ({ kind: "database" })),
  listAnnualLeaveBalances: vi.fn(),
  requireApiSession: vi.fn(),
  validateMutationOrigin: vi.fn(() => true),
}));

vi.mock("@/lib/auth/server", () => ({
  requireApiSession: mocks.requireApiSession,
  validateMutationOrigin: mocks.validateMutationOrigin,
}));
vi.mock("@/lib/database/client", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/database/annual-leave-repository", () => ({
  adjustAnnualLeaveBalance: mocks.adjustAnnualLeaveBalance,
  getAnnualLeaveEmployeeDetail: mocks.getAnnualLeaveEmployeeDetail,
  listAnnualLeaveBalances: mocks.listAnnualLeaveBalances,
}));

import { GET as listBalances } from "@/app/api/v1/annual-leave/balances/route";
import { GET as getBalanceDetail } from "@/app/api/v1/annual-leave/balances/[employeeId]/route";
import { POST as adjustBalance } from "@/app/api/v1/annual-leave/balances/[employeeId]/adjustments/route";

const directorSession = {
  expiresAt: "2026-12-31T00:00:00.000Z",
  user: {
    displayName: "Sample Director",
    email: "director@example.test",
    id: "director-1",
    isActive: true,
    mustChangePassword: false,
    role: "director" as const,
  },
};

const managerSession = {
  expiresAt: "2026-12-31T00:00:00.000Z",
  user: {
    displayName: "Sample Manager",
    email: "manager@example.test",
    id: "manager-1",
    isActive: true,
    mustChangePassword: false,
    role: "manager" as const,
  },
};

const hrManagerSession = {
  expiresAt: "2026-12-31T00:00:00.000Z",
  user: {
    displayName: "Sample HR Manager",
    email: "hr@example.test",
    id: "hr-manager-1",
    isActive: true,
    mustChangePassword: false,
    role: "hr_manager" as const,
  },
};

const viewerSession = {
  expiresAt: "2026-12-31T00:00:00.000Z",
  user: {
    displayName: "Sample Viewer",
    email: "viewer@example.test",
    id: "viewer-1",
    isActive: true,
    mustChangePassword: false,
    role: "viewer" as const,
  },
};

const balance = {
  adjustmentDays: 0,
  availableDays: 15,
  departmentCode: "reception",
  departmentName: "Reception",
  employeeEmail: "employee@example.test",
  employeeId: "employee-1",
  employeeName: "Sample Employee",
  entitlementDays: 21,
  isActive: true,
  pendingDays: 2,
  usedDays: 6,
  version: 2,
  year: 2026,
};

const detail = { balance, ledger: [] };

function request(
  pathname: string,
  options: { body?: unknown; method?: string } = {},
): Request {
  const method = options.method ?? "GET";
  const headers = new Headers({ Host: "leave.example" });
  if (method !== "GET") {
    headers.set("Origin", "https://leave.example");
    headers.set("Sec-Fetch-Site", "same-origin");
  }
  if (options.body !== undefined)
    headers.set("Content-Type", "application/json");
  return new Request(`https://leave.example${pathname}`, {
    method,
    headers,
    ...(options.body === undefined
      ? {}
      : { body: JSON.stringify(options.body) }),
  });
}

describe("annual leave role-scoped routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireApiSession.mockResolvedValue(directorSession);
    mocks.validateMutationOrigin.mockReturnValue(true);
    mocks.listAnnualLeaveBalances.mockResolvedValue([balance]);
    mocks.getAnnualLeaveEmployeeDetail.mockResolvedValue(detail);
    mocks.adjustAnnualLeaveBalance.mockResolvedValue({ kind: "ok", detail });
  });

  it("requires authenticated annual-leave read access before listing private balances", async () => {
    mocks.requireApiSession.mockResolvedValueOnce(
      Response.json({ error: { code: "ACCESS_DENIED" } }, { status: 403 }),
    );

    const response = await listBalances(
      request("/api/v1/annual-leave/balances?year=2026"),
    );

    expect(response.status).toBe(403);
    expect(mocks.listAnnualLeaveBalances).not.toHaveBeenCalled();
    expect(mocks.requireApiSession).toHaveBeenCalledWith(expect.any(Request), [
      "viewer",
      "manager",
      "hr_manager",
      "director",
    ]);
  });

  it.each([
    ["viewer", viewerSession],
    ["direct supervisor", managerSession],
    ["HR manager", hrManagerSession],
  ] as const)(
    "allows a %s to list balances and inspect an employee ledger",
    async (_role, session) => {
      mocks.requireApiSession.mockResolvedValue(session);

      const listResponse = await listBalances(
        request("/api/v1/annual-leave/balances?year=2026"),
      );
      const detailResponse = await getBalanceDetail(
        request("/api/v1/annual-leave/balances/employee-1?year=2026"),
        { params: Promise.resolve({ employeeId: "employee-1" }) },
      );

      expect(listResponse.status).toBe(200);
      expect(detailResponse.status).toBe(200);
      expect(mocks.requireApiSession).toHaveBeenNthCalledWith(
        1,
        expect.any(Request),
        ["viewer", "manager", "hr_manager", "director"],
      );
      expect(mocks.requireApiSession).toHaveBeenNthCalledWith(
        2,
        expect.any(Request),
        ["viewer", "manager", "hr_manager", "director"],
      );
    },
  );

  it("lists one leave year with private no-store caching", async () => {
    const response = await listBalances(
      request("/api/v1/annual-leave/balances?year=2026"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("private");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(mocks.listAnnualLeaveBalances).toHaveBeenCalledWith(
      expect.anything(),
      { year: 2026 },
    );
    await expect(response.json()).resolves.toEqual({
      data: { balances: [balance], year: 2026 },
    });
  });

  it("rejects an invalid leave year", async () => {
    const response = await listBalances(
      request("/api/v1/annual-leave/balances?year=invalid"),
    );

    expect(response.status).toBe(422);
    expect(mocks.listAnnualLeaveBalances).not.toHaveBeenCalled();
  });

  it("loads an employee ledger and returns a private 404", async () => {
    const found = await getBalanceDetail(
      request("/api/v1/annual-leave/balances/employee-1?year=2026"),
      { params: Promise.resolve({ employeeId: "employee-1" }) },
    );
    mocks.getAnnualLeaveEmployeeDetail.mockResolvedValueOnce(null);
    const missing = await getBalanceDetail(
      request("/api/v1/annual-leave/balances/missing?year=2026"),
      { params: Promise.resolve({ employeeId: "missing" }) },
    );

    expect(found.status).toBe(200);
    await expect(found.json()).resolves.toEqual({ data: { detail } });
    expect(missing.status).toBe(404);
  });

  it("requires a same-origin, valid, noted adjustment", async () => {
    mocks.validateMutationOrigin.mockReturnValueOnce(false);
    const forbidden = await adjustBalance(
      request("/api/v1/annual-leave/balances/employee-1/adjustments", {
        body: {
          daysDelta: 2,
          note: "Service correction",
          version: 2,
          year: 2026,
        },
        method: "POST",
      }),
      { params: Promise.resolve({ employeeId: "employee-1" }) },
    );
    const invalid = await adjustBalance(
      request("/api/v1/annual-leave/balances/employee-1/adjustments", {
        body: { daysDelta: 0, note: "", version: 2, year: 2026 },
        method: "POST",
      }),
      { params: Promise.resolve({ employeeId: "employee-1" }) },
    );

    expect(forbidden.status).toBe(403);
    expect(invalid.status).toBe(422);
    expect(mocks.adjustAnnualLeaveBalance).not.toHaveBeenCalled();
  });

  it("keeps balance adjustments director-only", async () => {
    mocks.requireApiSession.mockResolvedValueOnce(
      Response.json({ error: { code: "ACCESS_DENIED" } }, { status: 403 }),
    );

    const response = await adjustBalance(
      request("/api/v1/annual-leave/balances/employee-1/adjustments", {
        body: {
          daysDelta: 2,
          note: "Service correction",
          version: 2,
          year: 2026,
        },
        method: "POST",
      }),
      { params: Promise.resolve({ employeeId: "employee-1" }) },
    );

    expect(response.status).toBe(403);
    expect(mocks.requireApiSession).toHaveBeenCalledWith(expect.any(Request), [
      "director",
    ]);
    expect(mocks.adjustAnnualLeaveBalance).not.toHaveBeenCalled();
  });

  it("records an audited adjustment with the authenticated director id", async () => {
    const response = await adjustBalance(
      request("/api/v1/annual-leave/balances/employee-1/adjustments", {
        body: {
          daysDelta: 2,
          note: "Corrected opening entitlement",
          version: 2,
          year: 2026,
        },
        method: "POST",
      }),
      { params: Promise.resolve({ employeeId: "employee-1" }) },
    );

    expect(response.status).toBe(200);
    expect(mocks.adjustAnnualLeaveBalance).toHaveBeenCalledWith(
      expect.anything(),
      directorSession.user.id,
      "employee-1",
      {
        daysDelta: 2,
        note: "Corrected opening entitlement",
        version: 2,
        year: 2026,
      },
    );
  });

  it("maps stale and insufficient adjustments to actionable responses", async () => {
    mocks.adjustAnnualLeaveBalance.mockResolvedValueOnce({ kind: "conflict" });
    const conflict = await adjustBalance(
      request("/api/v1/annual-leave/balances/employee-1/adjustments", {
        body: { daysDelta: 1, note: "Correction", version: 1, year: 2026 },
        method: "POST",
      }),
      { params: Promise.resolve({ employeeId: "employee-1" }) },
    );
    mocks.adjustAnnualLeaveBalance.mockResolvedValueOnce({
      availableDays: 1,
      kind: "insufficient_balance",
    });
    const insufficient = await adjustBalance(
      request("/api/v1/annual-leave/balances/employee-1/adjustments", {
        body: { daysDelta: -2, note: "Correction", version: 2, year: 2026 },
        method: "POST",
      }),
      { params: Promise.resolve({ employeeId: "employee-1" }) },
    );

    expect(conflict.status).toBe(409);
    expect(insufficient.status).toBe(422);
    await expect(insufficient.json()).resolves.toMatchObject({
      error: { code: "INSUFFICIENT_ANNUAL_LEAVE" },
    });
  });
});
