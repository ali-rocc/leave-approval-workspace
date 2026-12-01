import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  assignApprovalRequest: vi.fn(),
  getDatabase: vi.fn(() => ({ kind: "database" })),
  listApprovalRequests: vi.fn(),
  performApprovalAction: vi.fn(),
  requireApiSession: vi.fn(),
  updateLeaveRequestDates: vi.fn(),
  validateMutationOrigin: vi.fn(() => true),
  wakeNotificationDelivery: vi.fn().mockResolvedValue({ kind: "delivered" }),
}));

vi.mock("@/lib/auth/server", () => ({
  requireApiSession: mocks.requireApiSession,
  validateMutationOrigin: mocks.validateMutationOrigin,
}));
vi.mock("@/lib/database/client", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/database/approval-repository", () => ({
  assignApprovalRequest: mocks.assignApprovalRequest,
  listApprovalRequests: mocks.listApprovalRequests,
  performApprovalAction: mocks.performApprovalAction,
  updateLeaveRequestDates: mocks.updateLeaveRequestDates,
}));
vi.mock("@/lib/integrations/notification-webhook", () => ({
  wakeNotificationDelivery: mocks.wakeNotificationDelivery,
}));

import { PATCH as assignRequest } from "@/app/api/v1/requests/[id]/assignment/route";
import { POST as actOnRequest } from "@/app/api/v1/requests/[id]/actions/route";
import { PATCH as editRequestDates } from "@/app/api/v1/requests/[id]/dates/route";
import { GET as listRequests } from "@/app/api/v1/requests/route";

const managerSession = {
  expiresAt: "2026-07-24T00:00:00.000Z",
  user: {
    displayName: "Sample Manager Alpha",
    email: "manager.alpha@example.test",
    id: "manager-1",
    isActive: true,
    mustChangePassword: false,
    role: "manager" as const,
  },
};
const directorSession = {
  ...managerSession,
  user: {
    ...managerSession.user,
    displayName: "Sample Director Alpha",
    email: "director.alpha@example.test",
    id: "director-1",
    role: "director" as const,
  },
};

function request(
  url: string,
  method = "GET",
  body?: Record<string, unknown>,
): Request {
  return new Request(url, {
    method,
    ...(body
      ? {
          body: JSON.stringify(body),
          headers: {
            "Content-Type": "application/json",
            Origin: "https://leave.example",
          },
        }
      : {}),
  });
}

describe("approval request route contracts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireApiSession.mockResolvedValue(managerSession);
    mocks.validateMutationOrigin.mockReturnValue(true);
  });

  it("returns 401 before a request queue can be read", async () => {
    mocks.requireApiSession.mockResolvedValueOnce(
      Response.json(
        { error: { code: "AUTHENTICATION_REQUIRED" } },
        { status: 401 },
      ),
    );

    const response = await listRequests(
      request("https://leave.example/api/v1/requests"),
    );

    expect(response.status).toBe(401);
    expect(mocks.listApprovalRequests).not.toHaveBeenCalled();
    expect(mocks.requireApiSession).toHaveBeenCalledWith(expect.any(Request), [
      "manager",
      "hr_manager",
      "director",
    ]);
  });

  it("returns 403 when repository request scope denies a manager", async () => {
    mocks.listApprovalRequests.mockReturnValueOnce({ kind: "forbidden" });

    const response = await listRequests(
      request("https://leave.example/api/v1/requests?view=all"),
    );

    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("returns month-independent status totals with the request list", async () => {
    mocks.listApprovalRequests.mockReturnValueOnce({
      kind: "ok",
      requests: [],
      summary: {
        actionNeeded: 0,
        approved: 1,
        cancelled: 0,
        hrApproved: 0,
        managerApproved: 0,
        pending: 0,
        rejected: 0,
        supervisorApproved: 0,
        total: 1,
      },
      total: 0,
    });

    const response = await listRequests(
      request("https://leave.example/api/v1/requests?view=action_needed"),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        requests: [],
        summary: { approved: 1, total: 1 },
        total: 0,
      },
    });
  });

  it("passes registry filters through the shared authorized request query", async () => {
    mocks.listApprovalRequests.mockReturnValueOnce({
      kind: "ok",
      requests: [],
      summary: {
        actionNeeded: 0,
        approved: 0,
        cancelled: 0,
        hrApproved: 0,
        managerApproved: 0,
        pending: 0,
        rejected: 0,
        supervisorApproved: 0,
        total: 0,
      },
      total: 0,
    });

    const response = await listRequests(
      request(
        "https://leave.example/api/v1/requests?view=all&kind=leave&employeeId=employee-1&department=laboratory&category=sick_leave&status=approved&source=google_forms&from=2026-01-01&to=2026-12-31",
      ),
    );

    expect(response.status).toBe(200);
    expect(mocks.listApprovalRequests).toHaveBeenCalledWith(
      { kind: "database" },
      managerSession.user,
      expect.objectContaining({
        category: "sick_leave",
        department: "laboratory",
        employeeId: "employee-1",
        from: "2026-01-01",
        kind: "leave",
        source: "google_forms",
        status: "approved",
        to: "2026-12-31",
        view: "all",
      }),
    );
  });

  it("returns 422 for malformed action data without touching state", async () => {
    const response = await actOnRequest(
      request(
        "https://leave.example/api/v1/requests/request-1/actions",
        "POST",
        {
          action: "reject",
        },
      ),
      { params: Promise.resolve({ id: "request-1" }) },
    );

    expect(response.status).toBe(422);
    expect(mocks.performApprovalAction).not.toHaveBeenCalled();
  });

  it("allows direct supervisors, HR managers, and directors through the action guard", async () => {
    mocks.requireApiSession.mockResolvedValueOnce(
      Response.json(
        { error: { code: "AUTHENTICATION_REQUIRED" } },
        { status: 401 },
      ),
    );

    const response = await actOnRequest(
      request(
        "https://leave.example/api/v1/requests/request-1/actions",
        "POST",
        { action: "approve", balanceVerified: true, version: 3 },
      ),
      { params: Promise.resolve({ id: "request-1" }) },
    );

    expect(response.status).toBe(401);
    expect(mocks.performApprovalAction).not.toHaveBeenCalled();
    expect(mocks.requireApiSession).toHaveBeenCalledWith(expect.any(Request), [
      "manager",
      "hr_manager",
      "director",
    ]);
  });

  it("returns 409 for an optimistic-lock conflict", async () => {
    mocks.performApprovalAction.mockReturnValueOnce({ kind: "conflict" });

    const response = await actOnRequest(
      request(
        "https://leave.example/api/v1/requests/request-1/actions",
        "POST",
        {
          action: "approve",
          version: 3,
        },
      ),
      { params: Promise.resolve({ id: "request-1" }) },
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "VERSION_CONFLICT" },
    });
    expect(mocks.wakeNotificationDelivery).not.toHaveBeenCalled();
  });

  it("wakes n8n after a successful approval-stage mutation", async () => {
    mocks.performApprovalAction.mockReturnValueOnce({
      kind: "ok",
      request: { id: "request-1", status: "pending", version: 4 },
    });

    const response = await actOnRequest(
      request(
        "https://leave.example/api/v1/requests/request-1/actions",
        "POST",
        { action: "approve", version: 3 },
      ),
      { params: Promise.resolve({ id: "request-1" }) },
    );

    expect(response.status).toBe(200);
    expect(mocks.wakeNotificationDelivery).toHaveBeenCalledOnce();
  });

  it("returns the yearly shortfall without finalizing annual leave", async () => {
    mocks.performApprovalAction.mockReturnValueOnce({
      balances: [{ availableDays: 4, requestedDays: 6, year: 2026 }],
      kind: "insufficient_annual_leave",
    });

    const response = await actOnRequest(
      request(
        "https://leave.example/api/v1/requests/request-1/actions",
        "POST",
        { action: "approve", version: 3 },
      ),
      { params: Promise.resolve({ id: "request-1" }) },
    );

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: "INSUFFICIENT_ANNUAL_LEAVE",
        details: [{ availableDays: 4, requestedDays: 6, year: 2026 }],
      },
    });
  });

  it("returns the monthly shortfall without finalizing an excuse", async () => {
    mocks.performApprovalAction.mockReturnValueOnce({
      balance: {
        availableMinutes: 30,
        month: "2026-08",
        requestedMinutes: 60,
      },
      kind: "insufficient_excuse_balance",
    });

    const response = await actOnRequest(
      request(
        "https://leave.example/api/v1/requests/request-1/actions",
        "POST",
        { action: "approve", version: 3 },
      ),
      { params: Promise.resolve({ id: "request-1" }) },
    );

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: "INSUFFICIENT_EXCUSE_BALANCE",
        details: {
          availableMinutes: 30,
          month: "2026-08",
          requestedMinutes: 60,
        },
      },
    });
    expect(mocks.wakeNotificationDelivery).not.toHaveBeenCalled();
  });

  it("requires an excuse to be linked to a roster employee before approval", async () => {
    mocks.performApprovalAction.mockReturnValueOnce({
      kind: "excuse_employee_required",
    });

    const response = await actOnRequest(
      request(
        "https://leave.example/api/v1/requests/request-1/actions",
        "POST",
        { action: "approve", version: 3 },
      ),
      { params: Promise.resolve({ id: "request-1" }) },
    );

    expect(response.status).toBe(422);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "EXCUSE_EMPLOYEE_REQUIRED" },
    });
    expect(mocks.wakeNotificationDelivery).not.toHaveBeenCalled();
  });

  it("returns a conflict for dates charged by another approved request", async () => {
    mocks.performApprovalAction.mockReturnValueOnce({
      dates: ["2026-08-03"],
      kind: "annual_leave_overlap",
    });

    const response = await actOnRequest(
      request(
        "https://leave.example/api/v1/requests/request-1/actions",
        "POST",
        { action: "approve", version: 3 },
      ),
      { params: Promise.resolve({ id: "request-1" }) },
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: "ANNUAL_LEAVE_OVERLAP",
        details: [{ date: "2026-08-03" }],
      },
    });
  });

  it("rejects a cross-origin assignment before repository access", async () => {
    mocks.validateMutationOrigin.mockReturnValueOnce(false);

    const response = await assignRequest(
      request(
        "https://leave.example/api/v1/requests/request-1/assignment",
        "PATCH",
        { managerUserId: "manager-2", version: 1 },
      ),
      { params: Promise.resolve({ id: "request-1" }) },
    );

    expect(response.status).toBe(403);
    expect(mocks.assignApprovalRequest).not.toHaveBeenCalled();
  });

  it("returns 409 for a stale director assignment", async () => {
    mocks.assignApprovalRequest.mockReturnValueOnce({ kind: "conflict" });

    const response = await assignRequest(
      request(
        "https://leave.example/api/v1/requests/request-1/assignment",
        "PATCH",
        { managerUserId: "manager-2", version: 1 },
      ),
      { params: Promise.resolve({ id: "request-1" }) },
    );

    expect(response.status).toBe(409);
  });

  it("wakes n8n after a successful director assignment", async () => {
    mocks.requireApiSession.mockResolvedValueOnce(directorSession);
    mocks.assignApprovalRequest.mockReturnValueOnce({
      kind: "ok",
      request: { id: "request-1", version: 2 },
    });

    const response = await assignRequest(
      request(
        "https://leave.example/api/v1/requests/request-1/assignment",
        "PATCH",
        { managerUserId: "manager-2", version: 1 },
      ),
      { params: Promise.resolve({ id: "request-1" }) },
    );

    expect(response.status).toBe(200);
    expect(mocks.wakeNotificationDelivery).toHaveBeenCalledOnce();
  });

  it("requires a director session and a nonblank amendment note", async () => {
    mocks.requireApiSession.mockResolvedValueOnce(directorSession);

    const response = await editRequestDates(
      request(
        "https://leave.example/api/v1/requests/request-1/dates",
        "PATCH",
        {
          endDate: "2026-08-02",
          note: "   ",
          startDate: "2026-08-01",
          version: 2,
        },
      ),
      { params: Promise.resolve({ id: "request-1" }) },
    );

    expect(response.status).toBe(422);
    expect(mocks.requireApiSession).toHaveBeenCalledWith(expect.any(Request), [
      "director",
    ]);
    expect(mocks.updateLeaveRequestDates).not.toHaveBeenCalled();
  });

  it.each([
    [{ kind: "conflict" }, 409, "VERSION_CONFLICT"],
    [
      {
        balances: [{ availableDays: 2, requestedDays: 3, year: 2026 }],
        kind: "insufficient_annual_leave",
      },
      422,
      "INSUFFICIENT_ANNUAL_LEAVE",
    ],
    [
      { kind: "annual_schedule_required" },
      422,
      "ANNUAL_LEAVE_SCHEDULE_REQUIRED",
    ],
    [
      { kind: "annual_no_chargeable_days" },
      422,
      "ANNUAL_LEAVE_NO_CHARGEABLE_DAYS",
    ],
    [
      { dates: ["2026-08-02"], kind: "annual_leave_overlap" },
      409,
      "ANNUAL_LEAVE_OVERLAP",
    ],
  ])(
    "maps a rejected date correction to its public API error",
    async (result, status, code) => {
      mocks.requireApiSession.mockResolvedValueOnce(directorSession);
      mocks.updateLeaveRequestDates.mockResolvedValueOnce(result);

      const response = await editRequestDates(
        request(
          "https://leave.example/api/v1/requests/request-1/dates",
          "PATCH",
          {
            endDate: "2026-08-02",
            note: "Employee returned early",
            startDate: "2026-08-01",
            version: 2,
          },
        ),
        { params: Promise.resolve({ id: "request-1" }) },
      );

      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toMatchObject({
        error: { code },
      });
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    },
  );

  it("returns the refreshed request after a director date correction", async () => {
    mocks.requireApiSession.mockResolvedValueOnce(directorSession);
    mocks.updateLeaveRequestDates.mockResolvedValueOnce({
      kind: "ok",
      request: { id: "request-1", startDate: "2026-08-01", version: 3 },
    });

    const response = await editRequestDates(
      request(
        "https://leave.example/api/v1/requests/request-1/dates",
        "PATCH",
        {
          endDate: "2026-08-02",
          note: "Employee returned early",
          startDate: "2026-08-01",
          version: 2,
        },
      ),
      { params: Promise.resolve({ id: "request-1" }) },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: { request: { id: "request-1", version: 3 } },
    });
    expect(mocks.wakeNotificationDelivery).toHaveBeenCalledOnce();
  });
});
