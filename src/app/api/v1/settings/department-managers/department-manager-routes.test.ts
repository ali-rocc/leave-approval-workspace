import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  getDatabase: vi.fn(() => ({ kind: "database" })),
  listDepartmentManagerSettings: vi.fn(),
  requireApiSession: vi.fn(),
  updateDepartmentManagerAssignment: vi.fn(),
  validateMutationOrigin: vi.fn(() => true),
}));

vi.mock("@/lib/auth/server", () => ({
  requireApiSession: mocks.requireApiSession,
  validateMutationOrigin: mocks.validateMutationOrigin,
}));
vi.mock("@/lib/database/client", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/database/department-manager-repository", () => ({
  listDepartmentManagerSettings: mocks.listDepartmentManagerSettings,
  updateDepartmentManagerAssignment: mocks.updateDepartmentManagerAssignment,
}));

import { GET as listDepartmentManagers } from "@/app/api/v1/settings/department-managers/route";
import { PATCH as updateDepartmentManager } from "@/app/api/v1/settings/department-managers/[departmentCode]/route";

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

const manager = {
  displayName: "Sample Manager",
  email: "manager@example.test",
  id: "manager-1",
};

const assignment = {
  departmentCode: "nursing",
  departmentName: "Nursing",
  employeeCount: 4,
  manager,
  updatedAt: "2026-07-27T12:00:00.000Z",
  updatedBy: {
    displayName: directorSession.user.displayName,
    email: directorSession.user.email,
    id: directorSession.user.id,
  },
  version: 2,
};

const settings = { assignments: [assignment], managers: [manager] };

function apiRequest(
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

const routeContext = {
  params: Promise.resolve({ departmentCode: "nursing" }),
};

describe("department manager settings routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireApiSession.mockResolvedValue(directorSession);
    mocks.validateMutationOrigin.mockReturnValue(true);
    mocks.listDepartmentManagerSettings.mockResolvedValue(settings);
    mocks.updateDepartmentManagerAssignment.mockResolvedValue({
      assignment,
      kind: "ok",
    });
  });

  it("keeps the settings list director-only", async () => {
    mocks.requireApiSession.mockResolvedValueOnce(
      Response.json(
        { error: { code: "AUTHENTICATION_REQUIRED" } },
        { status: 401 },
      ),
    );

    const response = await listDepartmentManagers(
      apiRequest("/api/v1/settings/department-managers"),
    );

    expect(response.status).toBe(401);
    expect(mocks.requireApiSession).toHaveBeenCalledWith(expect.any(Request), [
      "director",
    ]);
    expect(mocks.listDepartmentManagerSettings).not.toHaveBeenCalled();
  });

  it("keeps assignment changes director-only", async () => {
    mocks.requireApiSession.mockResolvedValueOnce(
      Response.json({ error: { code: "ACCESS_DENIED" } }, { status: 403 }),
    );

    const response = await updateDepartmentManager(
      apiRequest("/api/v1/settings/department-managers/nursing", {
        body: { managerUserId: manager.id, version: 1 },
        method: "PATCH",
      }),
      routeContext,
    );

    expect(response.status).toBe(403);
    expect(mocks.requireApiSession).toHaveBeenCalledWith(expect.any(Request), [
      "director",
    ]);
    expect(mocks.updateDepartmentManagerAssignment).not.toHaveBeenCalled();
  });

  it("returns the complete private routing settings payload", async () => {
    const response = await listDepartmentManagers(
      apiRequest("/api/v1/settings/department-managers"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.listDepartmentManagerSettings).toHaveBeenCalledWith(
      expect.anything(),
    );
    await expect(response.json()).resolves.toEqual({ data: settings });
  });

  it("rejects a cross-origin assignment change before repository access", async () => {
    mocks.validateMutationOrigin.mockReturnValueOnce(false);

    const response = await updateDepartmentManager(
      apiRequest("/api/v1/settings/department-managers/nursing", {
        body: { managerUserId: manager.id, version: 1 },
        method: "PATCH",
      }),
      routeContext,
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "INVALID_ORIGIN" },
    });
    expect(mocks.updateDepartmentManagerAssignment).not.toHaveBeenCalled();
  });

  it("persists an assignment with its version and director audit identity", async () => {
    const response = await updateDepartmentManager(
      apiRequest("/api/v1/settings/department-managers/nursing", {
        body: { managerUserId: manager.id, version: 1 },
        method: "PATCH",
      }),
      routeContext,
    );

    expect(response.status).toBe(200);
    expect(mocks.updateDepartmentManagerAssignment).toHaveBeenCalledWith(
      expect.anything(),
      "nursing",
      { managerUserId: manager.id, version: 1 },
      directorSession.user.id,
    );
    await expect(response.json()).resolves.toEqual({
      data: { assignment },
    });
  });

  it.each([
    [{ kind: "invalid_manager" }, 422, "INVALID_MANAGER"],
    [{ kind: "conflict" }, 409, "VERSION_CONFLICT"],
  ])(
    "maps a %s repository result to its stable API error",
    async (result, status, code) => {
      mocks.updateDepartmentManagerAssignment.mockResolvedValueOnce(result);

      const response = await updateDepartmentManager(
        apiRequest("/api/v1/settings/department-managers/nursing", {
          body: { managerUserId: manager.id, version: 1 },
          method: "PATCH",
        }),
        routeContext,
      );

      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toMatchObject({ error: { code } });
    },
  );
});
