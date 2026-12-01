import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  database: { kind: "database" },
  getUserById: vi.fn(),
  requireApiSession: vi.fn(),
  revokeUserSessions: vi.fn(),
  updateLocalUser: vi.fn(),
  validateMutationOrigin: vi.fn(() => true),
  wakeNotificationDelivery: vi.fn().mockResolvedValue({ kind: "disabled" }),
}));

vi.mock("@/lib/auth/server", () => ({
  requireApiSession: mocks.requireApiSession,
  validateMutationOrigin: mocks.validateMutationOrigin,
}));
vi.mock("@/lib/database/client", () => ({
  getDatabase: vi.fn(() => mocks.database),
}));
vi.mock("@/lib/database/auth-repository", () => ({
  getUserById: mocks.getUserById,
  revokeUserSessions: mocks.revokeUserSessions,
  updateLocalUser: mocks.updateLocalUser,
  UserManagementError: class UserManagementError extends Error {
    constructor(
      readonly code: string,
      message: string,
    ) {
      super(message);
    }
  },
}));
vi.mock("@/lib/integrations/notification-webhook", () => ({
  wakeNotificationDelivery: mocks.wakeNotificationDelivery,
}));
vi.mock("@/lib/observability/server-error", () => ({
  logServerError: vi.fn(),
}));

import { PATCH as updateUser } from "@/app/api/v1/users/[id]/route";
import { POST as revokeSessions } from "@/app/api/v1/users/[id]/revoke-sessions/route";

const directorSession = {
  expiresAt: "2026-08-03T20:00:00.000Z",
  user: {
    displayName: "Sample Medical Director",
    email: "director@example.test",
    id: "director-1",
    isActive: true,
    mustChangePassword: false,
    role: "director" as const,
  },
};

function mutationRequest(path: string, body = "{}"): Request {
  return new Request(`https://leave.example${path}`, {
    body,
    headers: {
      "Content-Type": "application/json",
      Origin: "https://leave.example",
    },
    method: "POST",
  });
}

describe("director user controls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireApiSession.mockResolvedValue(directorSession);
    mocks.validateMutationOrigin.mockReturnValue(true);
    mocks.wakeNotificationDelivery.mockResolvedValue({ kind: "disabled" });
  });

  it("passes explicit department-unassignment confirmation and the director actor", async () => {
    const updated = {
      ...directorSession.user,
      displayName: "Sample Direct Supervisor",
      email: "supervisor@example.test",
      id: "supervisor-1",
      isActive: false,
      role: "manager" as const,
    };
    mocks.updateLocalUser.mockResolvedValueOnce(updated);

    const request = mutationRequest(
      "/api/v1/users/supervisor-1",
      JSON.stringify({ isActive: false, unassignDepartments: true }),
    );
    const response = await updateUser(
      new Request(request, { method: "PATCH" }),
      { params: Promise.resolve({ id: "supervisor-1" }) },
    );

    expect(response.status).toBe(200);
    expect(mocks.updateLocalUser).toHaveBeenCalledWith(
      mocks.database,
      "supervisor-1",
      { isActive: false, unassignDepartments: true },
      undefined,
      directorSession.user.id,
    );
  });

  it("clears the browser cookie when a director changes their own role", async () => {
    mocks.updateLocalUser.mockResolvedValueOnce({
      ...directorSession.user,
      role: "viewer",
    });

    const request = mutationRequest(
      "/api/v1/users/director-1",
      JSON.stringify({ role: "viewer" }),
    );
    const response = await updateUser(
      new Request(request, { method: "PATCH" }),
      { params: Promise.resolve({ id: "director-1" }) },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toContain(
      "leave_calendar_session=",
    );
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("reports and clears the current browser session when revoking self", async () => {
    mocks.getUserById.mockResolvedValueOnce(directorSession.user);
    mocks.revokeUserSessions.mockResolvedValueOnce(1);

    const response = await revokeSessions(
      mutationRequest("/api/v1/users/director-1/revoke-sessions"),
      { params: Promise.resolve({ id: "director-1" }) },
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      data: { revokedCurrentSession: true, revokedSessions: 1 },
    });
    expect(response.headers.get("set-cookie")).toContain(
      "leave_calendar_session=",
    );
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("gives a clear idempotent result when another user is already signed out", async () => {
    mocks.getUserById.mockResolvedValueOnce({
      ...directorSession.user,
      id: "viewer-1",
      role: "viewer",
    });
    mocks.revokeUserSessions.mockResolvedValueOnce(0);

    const response = await revokeSessions(
      mutationRequest("/api/v1/users/viewer-1/revoke-sessions"),
      { params: Promise.resolve({ id: "viewer-1" }) },
    );

    await expect(response.json()).resolves.toEqual({
      data: { revokedCurrentSession: false, revokedSessions: 0 },
    });
    expect(response.headers.has("set-cookie")).toBe(false);
  });
});
