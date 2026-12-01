import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  createExcuseBalanceAdjustment: vi.fn(),
  getDatabase: vi.fn(() => ({ kind: "database" })),
  getEmployeeExcuseBalance: vi.fn(),
  getExcuseBalanceSummary: vi.fn(),
  requireApiSession: vi.fn(),
  validateMutationOrigin: vi.fn(() => true),
}));

vi.mock("@/lib/auth/server", () => ({
  requireApiSession: mocks.requireApiSession,
  validateMutationOrigin: mocks.validateMutationOrigin,
}));
vi.mock("@/lib/database/client", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/database/excuse-balance-repository", () => ({
  createExcuseBalanceAdjustment: mocks.createExcuseBalanceAdjustment,
  getEmployeeExcuseBalance: mocks.getEmployeeExcuseBalance,
  getExcuseBalanceSummary: mocks.getExcuseBalanceSummary,
}));

import { GET as listBalances } from "@/app/api/v1/excuse-balances/route";
import { GET as getBalanceDetail } from "@/app/api/v1/excuse-balances/[employeeId]/route";
import { POST as adjustBalance } from "@/app/api/v1/excuse-balances/[employeeId]/adjustments/route";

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

const balance = {
  adjustmentMinutes: 0,
  availableMinutes: 180,
  departmentCode: "reception",
  departmentName: "Reception",
  employeeEmail: "employee@example.test",
  employeeId: "employee-1",
  employeeName: "Sample Employee",
  entitlementMinutes: 240,
  isActive: true,
  month: "2026-08",
  pendingMinutes: 30,
  usedMinutes: 60,
  version: 2,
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
  if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
  }
  return new Request(`https://leave.example${pathname}`, {
    method,
    headers,
    ...(options.body === undefined
      ? {}
      : { body: JSON.stringify(options.body) }),
  });
}

describe("excuse balance role-scoped routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireApiSession.mockResolvedValue(directorSession);
    mocks.validateMutationOrigin.mockReturnValue(true);
    mocks.getExcuseBalanceSummary.mockResolvedValue([balance]);
    mocks.getEmployeeExcuseBalance.mockResolvedValue(detail);
    mocks.createExcuseBalanceAdjustment.mockResolvedValue({
      detail,
      kind: "ok",
    });
  });

  it.each([
    ["viewer", viewerSession],
    ["direct supervisor", managerSession],
    ["HR manager", hrManagerSession],
  ] as const)(
    "allows an authenticated %s to list and inspect monthly balances",
    async (_role, session) => {
      mocks.requireApiSession.mockResolvedValue(session);

      const listResponse = await listBalances(
        request("/api/v1/excuse-balances?month=2026-08"),
      );
      const detailResponse = await getBalanceDetail(
        request("/api/v1/excuse-balances/employee-1?month=2026-08"),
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

  it("lists one month with private no-store caching", async () => {
    const response = await listBalances(
      request("/api/v1/excuse-balances?month=2026-08"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("private");
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(mocks.getExcuseBalanceSummary).toHaveBeenCalledWith(
      expect.anything(),
      { month: "2026-08" },
    );
    await expect(response.json()).resolves.toEqual({
      data: { balances: [balance], month: "2026-08" },
    });
  });

  it("rejects an invalid month before reading the database", async () => {
    const response = await listBalances(
      request("/api/v1/excuse-balances?month=August"),
    );

    expect(response.status).toBe(422);
    expect(mocks.getExcuseBalanceSummary).not.toHaveBeenCalled();
  });

  it("returns a private 404 when the employee does not exist", async () => {
    mocks.getEmployeeExcuseBalance.mockResolvedValueOnce(null);
    const response = await getBalanceDetail(
      request("/api/v1/excuse-balances/missing?month=2026-08"),
      { params: Promise.resolve({ employeeId: "missing" }) },
    );

    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toContain("private");
  });

  it("keeps same-origin, audited adjustments director-only", async () => {
    mocks.requireApiSession.mockResolvedValueOnce(
      Response.json({ error: { code: "ACCESS_DENIED" } }, { status: 403 }),
    );
    const viewerResponse = await adjustBalance(
      request("/api/v1/excuse-balances/employee-1/adjustments", {
        body: {
          minutesDelta: 30,
          month: "2026-08",
          note: "Approved policy exception",
          version: 2,
        },
        method: "POST",
      }),
      { params: Promise.resolve({ employeeId: "employee-1" }) },
    );
    expect(viewerResponse.status).toBe(403);

    mocks.requireApiSession.mockResolvedValueOnce(directorSession);
    mocks.validateMutationOrigin.mockReturnValueOnce(false);
    const crossOriginResponse = await adjustBalance(
      request("/api/v1/excuse-balances/employee-1/adjustments", {
        body: {
          minutesDelta: 30,
          month: "2026-08",
          note: "Approved policy exception",
          version: 2,
        },
        method: "POST",
      }),
      { params: Promise.resolve({ employeeId: "employee-1" }) },
    );
    expect(crossOriginResponse.status).toBe(403);
    expect(mocks.createExcuseBalanceAdjustment).not.toHaveBeenCalled();
  });

  it("records a director adjustment and maps stale or insufficient balances", async () => {
    const successful = await adjustBalance(
      request("/api/v1/excuse-balances/employee-1/adjustments", {
        body: {
          minutesDelta: 30,
          month: "2026-08",
          note: "Approved policy exception",
          version: 2,
        },
        method: "POST",
      }),
      { params: Promise.resolve({ employeeId: "employee-1" }) },
    );
    expect(successful.status).toBe(200);
    expect(mocks.createExcuseBalanceAdjustment).toHaveBeenCalledWith(
      expect.anything(),
      "director-1",
      "employee-1",
      {
        minutesDelta: 30,
        month: "2026-08",
        note: "Approved policy exception",
        version: 2,
      },
    );

    mocks.createExcuseBalanceAdjustment.mockResolvedValueOnce({
      kind: "conflict",
    });
    const conflict = await adjustBalance(
      request("/api/v1/excuse-balances/employee-1/adjustments", {
        body: {
          minutesDelta: 30,
          month: "2026-08",
          note: "Correction",
          version: 1,
        },
        method: "POST",
      }),
      { params: Promise.resolve({ employeeId: "employee-1" }) },
    );
    expect(conflict.status).toBe(409);

    mocks.createExcuseBalanceAdjustment.mockResolvedValueOnce({
      availableMinutes: 30,
      kind: "insufficient_balance",
    });
    const insufficient = await adjustBalance(
      request("/api/v1/excuse-balances/employee-1/adjustments", {
        body: {
          minutesDelta: -60,
          month: "2026-08",
          note: "Correction",
          version: 2,
        },
        method: "POST",
      }),
      { params: Promise.resolve({ employeeId: "employee-1" }) },
    );
    expect(insufficient.status).toBe(422);
    await expect(insufficient.json()).resolves.toMatchObject({
      error: { code: "INSUFFICIENT_EXCUSE_BALANCE" },
    });
  });
});
