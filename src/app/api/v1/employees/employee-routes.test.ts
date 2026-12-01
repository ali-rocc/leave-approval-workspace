import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => {
  class MockEmployeeManagementError extends Error {
    readonly code: string;

    constructor(code: string, message: string) {
      super(message);
      this.name = "EmployeeManagementError";
      this.code = code;
    }
  }

  return {
    archiveRosterEmployee: vi.fn(),
    createRosterEmployee: vi.fn(),
    EmployeeManagementError: MockEmployeeManagementError,
    getDatabase: vi.fn(() => ({ kind: "database" })),
    listEmployeeDepartments: vi.fn(),
    listRosterEmployees: vi.fn(),
    requireApiSession: vi.fn(),
    updateRosterEmployee: vi.fn(),
    validateMutationOrigin: vi.fn(() => true),
    wakeNotificationDelivery: vi.fn(),
    isEmployeeDepartmentEditingEnabled: vi.fn(() => false),
  };
});

vi.mock("@/lib/config/employee-department-editing", () => ({
  isEmployeeDepartmentEditingEnabled: mocks.isEmployeeDepartmentEditingEnabled,
}));

vi.mock("@/lib/auth/server", () => ({
  requireApiSession: mocks.requireApiSession,
  validateMutationOrigin: mocks.validateMutationOrigin,
}));
vi.mock("@/lib/database/client", () => ({ getDatabase: mocks.getDatabase }));
vi.mock("@/lib/database/employee-repository", () => ({
  archiveRosterEmployee: mocks.archiveRosterEmployee,
  createRosterEmployee: mocks.createRosterEmployee,
  EmployeeManagementError: mocks.EmployeeManagementError,
  listEmployeeDepartments: mocks.listEmployeeDepartments,
  listRosterEmployees: mocks.listRosterEmployees,
  updateRosterEmployee: mocks.updateRosterEmployee,
}));
vi.mock("@/lib/integrations/notification-webhook", () => ({
  wakeNotificationDelivery: mocks.wakeNotificationDelivery,
}));

import {
  DELETE as archiveEmployeeRoute,
  PATCH as updateEmployeeRoute,
} from "@/app/api/v1/employees/[id]/route";
import {
  GET as listEmployeesRoute,
  POST as createEmployeeRoute,
} from "@/app/api/v1/employees/route";

const directorSession = {
  expiresAt: "2026-07-26T00:00:00.000Z",
  user: {
    displayName: "Sample Director Alpha",
    email: "director.alpha@example.test",
    id: "director-1",
    isActive: true,
    mustChangePassword: false,
    role: "director" as const,
  },
};

const employee = {
  aliases: ["sample assistant echo"],
  archivedAt: null,
  birthDate: "1990-08-02",
  createdAt: "2026-07-25T10:00:00.000Z",
  departmentCode: "nursing",
  departmentCodes: ["nursing"],
  departmentName: "Nursing",
  departmentNames: ["Nursing"],
  displayName: "Sample Dental Assistant Echo",
  doctorCode: null,
  email: "assistant.echo@example.test",
  id: "employee-1",
  isActive: true,
  specialty: null,
  updatedAt: "2026-07-25T10:00:00.000Z",
  version: 1,
};

function apiRequest(
  pathname: string,
  options: {
    body?: unknown;
    method?: string;
    origin?: string;
  } = {},
): Request {
  const headers = new Headers({ Host: "leave.example" });
  const method = options.method ?? "GET";
  if (method !== "GET") {
    headers.set("Origin", options.origin ?? "https://leave.example");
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

describe("employee directory route contracts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isEmployeeDepartmentEditingEnabled.mockReturnValue(false);
    mocks.requireApiSession.mockResolvedValue(directorSession);
    mocks.validateMutationOrigin.mockReturnValue(true);
    mocks.listEmployeeDepartments.mockReturnValue([
      { code: "nursing", name: "Nursing" },
    ]);
    mocks.listRosterEmployees.mockReturnValue([employee]);
    mocks.createRosterEmployee.mockReturnValue(employee);
    mocks.updateRosterEmployee.mockReturnValue({ ...employee, version: 2 });
    mocks.archiveRosterEmployee.mockReturnValue({
      ...employee,
      archivedAt: "2026-07-25T11:00:00.000Z",
      isActive: false,
      version: 2,
    });
  });

  it("requires an authorized session before listing employees", async () => {
    mocks.requireApiSession.mockResolvedValueOnce(
      Response.json(
        { error: { code: "AUTHENTICATION_REQUIRED" } },
        { status: 401 },
      ),
    );

    const response = await listEmployeesRoute(apiRequest("/api/v1/employees"));

    expect(response.status).toBe(401);
    expect(mocks.listRosterEmployees).not.toHaveBeenCalled();
    expect(mocks.requireApiSession).toHaveBeenCalledWith(expect.any(Request), [
      "hr_manager",
      "director",
    ]);
  });

  it("preserves a role-denial response before repository access", async () => {
    mocks.requireApiSession.mockResolvedValueOnce(
      Response.json({ error: { code: "ACCESS_DENIED" } }, { status: 403 }),
    );

    const response = await createEmployeeRoute(
      apiRequest("/api/v1/employees", {
        body: {
          departmentCode: "nursing",
          displayName: "Sample Dental Assistant Echo",
        },
        method: "POST",
      }),
    );

    expect(response.status).toBe(403);
    expect(mocks.createRosterEmployee).not.toHaveBeenCalled();
  });

  it("lists employees and departments with private caching", async () => {
    const response = await listEmployeesRoute(apiRequest("/api/v1/employees"));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(mocks.listRosterEmployees).toHaveBeenCalledWith(expect.anything());
    await expect(response.json()).resolves.toEqual({
      data: {
        departmentEditingEnabled: false,
        departments: [{ code: "nursing", name: "Nursing" }],
        employees: [employee],
      },
    });
  });

  it("creates an employee as the authenticated HR manager or director", async () => {
    const response = await createEmployeeRoute(
      apiRequest("/api/v1/employees", {
        body: {
          aliases: ["Sample Assistant Echo"],
          birthDate: "1990-08-02",
          departmentCode: "nursing",
          displayName: "Sample Dental Assistant Echo",
          email: "  ASSISTANT.ECHO@EXAMPLE.TEST  ",
        },
        method: "POST",
      }),
    );

    expect(response.status).toBe(201);
    expect(mocks.createRosterEmployee).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        birthDate: "1990-08-02",
        displayName: "Sample Dental Assistant Echo",
        email: "assistant.echo@example.test",
      }),
      directorSession.user.id,
    );
    expect(mocks.requireApiSession).toHaveBeenCalledWith(expect.any(Request), [
      "hr_manager",
      "director",
    ]);
    expect(mocks.wakeNotificationDelivery).toHaveBeenCalledOnce();
    await expect(response.json()).resolves.toEqual({ data: { employee } });
  });

  it("requires a valid personal email when creating an employee", async () => {
    const response = await createEmployeeRoute(
      apiRequest("/api/v1/employees", {
        body: {
          aliases: [],
          departmentCode: "nursing",
          displayName: "Sample Dental Assistant Foxtrot",
        },
        method: "POST",
      }),
    );

    expect(response.status).toBe(422);
    expect(mocks.createRosterEmployee).not.toHaveBeenCalled();
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: "VALIDATION_FAILED",
        details: expect.arrayContaining([
          expect.objectContaining({ field: "email" }),
        ]),
      },
    });
  });

  it("rejects a cross-origin mutation before repository access", async () => {
    mocks.validateMutationOrigin.mockReturnValueOnce(false);

    const response = await archiveEmployeeRoute(
      apiRequest("/api/v1/employees/employee-1", {
        body: { version: 1 },
        method: "DELETE",
        origin: "https://attacker.example",
      }),
      { params: Promise.resolve({ id: "employee-1" }) },
    );

    expect(response.status).toBe(403);
    expect(mocks.archiveRosterEmployee).not.toHaveBeenCalled();
  });

  it("updates and archives persisted employee records with a version", async () => {
    const updated = await updateEmployeeRoute(
      apiRequest("/api/v1/employees/employee-1", {
        body: { isActive: false, version: 1 },
        method: "PATCH",
      }),
      { params: Promise.resolve({ id: "employee-1" }) },
    );
    const archived = await archiveEmployeeRoute(
      apiRequest("/api/v1/employees/employee-1", {
        body: { version: 2 },
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: "employee-1" }) },
    );

    expect(updated.status).toBe(200);
    expect(archived.status).toBe(200);
    expect(mocks.updateRosterEmployee).toHaveBeenCalledWith(
      expect.anything(),
      "employee-1",
      expect.objectContaining({ isActive: false, version: 1 }),
      directorSession.user.id,
    );
    expect(mocks.archiveRosterEmployee).toHaveBeenCalledWith(
      expect.anything(),
      "employee-1",
      2,
      directorSession.user.id,
    );
  });

  it("blocks department changes when the test-only setting is disabled", async () => {
    const response = await updateEmployeeRoute(
      apiRequest("/api/v1/employees/employee-1", {
        body: { departmentCode: "hr", version: 1 },
        method: "PATCH",
      }),
      { params: Promise.resolve({ id: "employee-1" }) },
    );
    expect(response.status).toBe(403);
    expect(mocks.updateRosterEmployee).not.toHaveBeenCalled();
  });

  it("allows a versioned department change in the isolated test app", async () => {
    mocks.isEmployeeDepartmentEditingEnabled.mockReturnValue(true);
    const response = await updateEmployeeRoute(
      apiRequest("/api/v1/employees/employee-1", {
        body: { departmentCode: "hr", version: 1 },
        method: "PATCH",
      }),
      { params: Promise.resolve({ id: "employee-1" }) },
    );
    expect(response.status).toBe(200);
    expect(mocks.updateRosterEmployee).toHaveBeenCalledWith(
      expect.anything(),
      "employee-1",
      { departmentCode: "hr", version: 1 },
      directorSession.user.id,
    );
    expect(mocks.wakeNotificationDelivery).not.toHaveBeenCalled();
  });

  it("reactivates an archived employee through PATCH", async () => {
    const response = await updateEmployeeRoute(
      apiRequest("/api/v1/employees/employee-1", {
        body: { isActive: true, version: 2 },
        method: "PATCH",
      }),
      { params: Promise.resolve({ id: "employee-1" }) },
    );

    expect(response.status).toBe(200);
    expect(mocks.updateRosterEmployee).toHaveBeenCalledWith(
      expect.anything(),
      "employee-1",
      { isActive: true, version: 2 },
      directorSession.user.id,
    );
  });

  it("updates and normalizes an employee personal email through PATCH", async () => {
    mocks.updateRosterEmployee.mockReturnValueOnce({
      ...employee,
      email: "assistant.echo.new@example.test",
      version: 2,
    });

    const response = await updateEmployeeRoute(
      apiRequest("/api/v1/employees/employee-1", {
        body: {
          email: "  ASSISTANT.ECHO.NEW@EXAMPLE.TEST  ",
          version: 1,
        },
        method: "PATCH",
      }),
      { params: Promise.resolve({ id: "employee-1" }) },
    );

    expect(response.status).toBe(200);
    expect(mocks.updateRosterEmployee).toHaveBeenCalledWith(
      expect.anything(),
      "employee-1",
      { email: "assistant.echo.new@example.test", version: 1 },
      directorSession.user.id,
    );
    expect(mocks.wakeNotificationDelivery).toHaveBeenCalledOnce();
  });

  it("wakes birthday delivery immediately after changing a birthdate", async () => {
    const response = await updateEmployeeRoute(
      apiRequest("/api/v1/employees/employee-1", {
        body: { birthDate: "1990-08-02", version: 1 },
        method: "PATCH",
      }),
      { params: Promise.resolve({ id: "employee-1" }) },
    );

    expect(response.status).toBe(200);
    expect(mocks.wakeNotificationDelivery).toHaveBeenCalledOnce();
  });

  it("returns 409 when an employee email already belongs to the roster", async () => {
    mocks.updateRosterEmployee.mockImplementationOnce(() => {
      throw new mocks.EmployeeManagementError(
        "employee_email_exists",
        "An employee with this email address already exists",
      );
    });

    const response = await updateEmployeeRoute(
      apiRequest("/api/v1/employees/employee-1", {
        body: { email: "duplicate@example.test", version: 1 },
        method: "PATCH",
      }),
      { params: Promise.resolve({ id: "employee-1" }) },
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "EMPLOYEE_EMAIL_EXISTS" },
    });
  });

  it("returns 409 when an employee mutation uses a stale version", async () => {
    mocks.archiveRosterEmployee.mockImplementationOnce(() => {
      throw new mocks.EmployeeManagementError(
        "stale_version",
        "The employee changed before this request",
      );
    });

    const response = await archiveEmployeeRoute(
      apiRequest("/api/v1/employees/employee-1", {
        body: { version: 1 },
        method: "DELETE",
      }),
      { params: Promise.resolve({ id: "employee-1" }) },
    );

    expect(response.status).toBe(409);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "VERSION_CONFLICT" },
    });
  });
});
