import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const databaseState = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("server-only", () => ({}));
// This suite uses SQLite fixtures; department assignment runtime queries are Postgres-only.
vi.mock("@/lib/database/postgres-department-manager-repository", () => ({
  listManagedDepartmentCodesPostgres: async () => [],
}));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/database/client", () => ({
  getDatabase: () => databaseState.current,
}));

import { POST as changePassword } from "@/app/api/v1/auth/change-password/route";
import { POST as login } from "@/app/api/v1/auth/login/route";
import { POST as logout } from "@/app/api/v1/auth/logout/route";
import { GET as getSession } from "@/app/api/v1/auth/session/route";
import { GET as getCalendar } from "@/app/api/v1/calendar/route";
import { GET as getAnnualLeaveBalances } from "@/app/api/v1/annual-leave/balances/route";
import { GET as getAnnualLeaveBalanceDetail } from "@/app/api/v1/annual-leave/balances/[employeeId]/route";
import { POST as adjustAnnualLeaveBalance } from "@/app/api/v1/annual-leave/balances/[employeeId]/adjustments/route";
import {
  GET as getEmployees,
  POST as createEmployee,
} from "@/app/api/v1/employees/route";
import { DELETE as archiveEmployee } from "@/app/api/v1/employees/[id]/route";
import { GET as getRequests } from "@/app/api/v1/requests/route";
import { GET as getCalendarSettings } from "@/app/api/v1/settings/calendar/route";
import { POST as createLeaveCategory } from "@/app/api/v1/leave-categories/route";
import { POST as createDepartment } from "@/app/api/v1/departments/route";
import {
  GET as getWorkflowSettings,
  PATCH as updateWorkflowSettings,
} from "@/app/api/v1/settings/workflow/route";
import { GET as getUsers, POST as createUser } from "@/app/api/v1/users/route";
import {
  authenticateUser,
  createLocalUser,
} from "@/lib/database/auth-repository";
import type { UserRole } from "@/lib/domain/auth";

const migrationsDirectory = path.resolve(process.cwd(), "database/migrations");
const migrationSql = fs
  .readdirSync(migrationsDirectory)
  .filter((fileName) => fileName.endsWith(".sql"))
  .sort()
  .map((fileName) =>
    fs.readFileSync(path.join(migrationsDirectory, fileName), "utf8"),
  )
  .join("\n");

const initialPassword = "A-valid-initial-password-2026";
let database: DatabaseSync;
let tokens: Record<UserRole, string>;

function apiRequest(
  pathname: string,
  options: {
    body?: Record<string, unknown>;
    method?: string;
    origin?: string;
    token?: string;
  } = {},
): Request {
  const headers = new Headers({ Host: "leave.example" });
  if (options.token) {
    headers.set("Cookie", `leave_calendar_session=${options.token}`);
  }
  if (options.method && options.method !== "GET") {
    headers.set("Origin", options.origin ?? "https://leave.example");
    headers.set("Sec-Fetch-Site", "same-origin");
  }
  if (options.body) headers.set("Content-Type", "application/json");
  return new Request(`https://leave.example${pathname}`, {
    method: options.method ?? "GET",
    headers,
    ...(options.body ? { body: JSON.stringify(options.body) } : {}),
  });
}

function sessionTokenFrom(response: Response): string {
  const cookie = response.headers.get("set-cookie");
  const token = /leave_calendar_session=([^;]+)/.exec(cookie ?? "")?.[1];
  if (!token) throw new Error("Response did not set a session cookie");
  return token;
}

function expectActiveSessionCookie(response: Response): void {
  const cookie = response.headers.get("set-cookie") ?? "";
  expect(cookie).toMatch(/^leave_calendar_session=[^;]+/);
  expect(cookie).toMatch(/(?:^|;\s*)Path=\//i);
  expect(cookie).toMatch(/(?:^|;\s*)HttpOnly(?:;|$)/i);
  expect(cookie).toMatch(/(?:^|;\s*)SameSite=Lax(?:;|$)/i);
  expect(cookie).not.toMatch(/(?:^|;\s*)Secure(?:;|$)/i);

  const maxAge = /(?:^|;\s*)Max-Age=(\d+)/i.exec(cookie)?.[1];
  const expires = /(?:^|;\s*)Expires=([^;]+)/i.exec(cookie)?.[1];
  expect(Number(maxAge)).toBeGreaterThan(0);
  expect(Date.parse(expires ?? "")).toBeGreaterThan(Date.now());
}

function expectClearedSessionCookie(response: Response): void {
  const cookie = response.headers.get("set-cookie") ?? "";
  expect(cookie).toMatch(/^leave_calendar_session=;/);
  expect(cookie).toMatch(/(?:^|;\s*)Path=\//i);
  expect(cookie).toMatch(/(?:^|;\s*)HttpOnly(?:;|$)/i);
  expect(cookie).toMatch(/(?:^|;\s*)Max-Age=0(?:;|$)/i);
  const expires = /(?:^|;\s*)Expires=([^;]+)/i.exec(cookie)?.[1];
  expect(Date.parse(expires ?? "")).toBe(0);
}

async function createReadyAccount(role: UserRole): Promise<string> {
  const user = await createLocalUser(database, {
    displayName: `${role} account`,
    email: `${role}@example.com`,
    password: initialPassword,
    role,
  });
  database
    .prepare("update users set must_change_password = 0 where id = ?")
    .run(user.id);
  const result = await authenticateUser(database, user.email, initialPassword);
  if (result.kind !== "authenticated") {
    throw new Error(`Could not authenticate ${role} test account`);
  }
  return result.session.token;
}

beforeEach(async () => {
  database = new DatabaseSync(":memory:");
  database.exec("pragma foreign_keys = on");
  database.exec(migrationSql);
  databaseState.current = database;
  tokens = {
    director: await createReadyAccount("director"),
    hr_manager: await createReadyAccount("hr_manager"),
    manager: await createReadyAccount("manager"),
    viewer: await createReadyAccount("viewer"),
  };
});

afterEach(() => {
  database.close();
  databaseState.current = null;
});

describe("real-session API role matrix", () => {
  it.each(["viewer", "manager", "hr_manager"] as const)(
    "prevents %s from creating departments",
    async (role) => {
      const response = await createDepartment(
        apiRequest("/api/v1/departments", {
          method: "POST",
          token: tokens[role],
          body: {
            name: "Quality Assurance",
            color: "#475569",
            maxAwayPerDay: 2,
            warningAt: 1,
          },
        }),
      );
      expect(response.status).toBe(403);
    },
  );
  it("requires a session, same-origin request and valid department fields", async () => {
    expect(
      (
        await createDepartment(
          apiRequest("/api/v1/departments", { method: "POST", body: {} }),
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await createDepartment(
          apiRequest("/api/v1/departments", {
            method: "POST",
            token: tokens.director,
            origin: "https://other.example",
            body: {},
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await createDepartment(
          apiRequest("/api/v1/departments", {
            method: "POST",
            token: tokens.director,
            body: {
              name: "Quality Assurance",
              color: "#475569",
              maxAwayPerDay: 2,
              warningAt: 3,
              code: "doctors",
            },
          }),
        )
      ).status,
    ).toBe(422);
  });
  it.each(["viewer", "manager", "hr_manager"] as const)(
    "prevents %s from creating leave categories",
    async (role) => {
      const response = await createLeaveCategory(
        apiRequest("/api/v1/leave-categories", {
          method: "POST",
          token: tokens[role],
          body: {
            name: "Training Leave",
            color: "#0d9488",
            maxAwayPerDay: 2,
            maxDaysPerRequest: 30,
          },
        }),
      );
      expect(response.status).toBe(403);
    },
  );
  it("requires a session, same-origin request and valid category fields", async () => {
    const unauthorized = await createLeaveCategory(
      apiRequest("/api/v1/leave-categories", { method: "POST", body: {} }),
    );
    expect(unauthorized.status).toBe(401);
    const crossOrigin = await createLeaveCategory(
      apiRequest("/api/v1/leave-categories", {
        method: "POST",
        token: tokens.director,
        origin: "https://other.example",
        body: {},
      }),
    );
    expect(crossOrigin.status).toBe(403);
    const invalid = await createLeaveCategory(
      apiRequest("/api/v1/leave-categories", {
        method: "POST",
        token: tokens.director,
        body: {
          name: "Training Leave",
          color: "invalid",
          maxAwayPerDay: 0,
          maxDaysPerRequest: 367,
          code: "annual_leave",
        },
      }),
    );
    expect(invalid.status).toBe(422);
  });
  it("requires a session before calendar access", async () => {
    const response = await getCalendar(
      apiRequest("/api/v1/calendar?start=2026-07-01&end=2026-07-31"),
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it.each([
    ["viewer", 200, 403, 200, 200, 403, 403, 403, 403],
    ["manager", 200, 200, 200, 200, 403, 403, 403, 403],
    ["hr_manager", 200, 200, 200, 200, 403, 403, 403, 200],
    ["director", 200, 200, 200, 200, 200, 200, 200, 200],
  ] as const)(
    "enforces read scopes for %s accounts",
    async (
      role,
      calendarStatus,
      requestsStatus,
      annualLeaveBalancesStatus,
      annualLeaveDetailStatus,
      calendarSettingsStatus,
      workflowStatus,
      usersStatus,
      employeesStatus,
    ) => {
      const token = tokens[role];
      const employeeId = database
        .prepare("select id from employees order by id limit 1")
        .get() as { id: string };
      const responses = await Promise.all([
        getCalendar(
          apiRequest("/api/v1/calendar?start=2026-07-01&end=2026-07-31", {
            token,
          }),
        ),
        getRequests(apiRequest("/api/v1/requests?view=all", { token })),
        getAnnualLeaveBalances(
          apiRequest("/api/v1/annual-leave/balances?year=2026", { token }),
        ),
        getAnnualLeaveBalanceDetail(
          apiRequest(
            `/api/v1/annual-leave/balances/${employeeId.id}?year=2026`,
            { token },
          ),
          { params: Promise.resolve({ employeeId: employeeId.id }) },
        ),
        getCalendarSettings(apiRequest("/api/v1/settings/calendar", { token })),
        getWorkflowSettings(apiRequest("/api/v1/settings/workflow", { token })),
        getUsers(apiRequest("/api/v1/users", { token })),
        getEmployees(apiRequest("/api/v1/employees", { token })),
      ]);

      expect(responses.map((response) => response.status)).toEqual([
        calendarStatus,
        requestsStatus,
        annualLeaveBalancesStatus,
        annualLeaveDetailStatus,
        calendarSettingsStatus,
        workflowStatus,
        usersStatus,
        employeesStatus,
      ]);
    },
  );

  it("keeps annual leave balance adjustments director-only", async () => {
    const employee = database
      .prepare(
        `select employee_id as employeeId, version
         from annual_leave_accounts
         where leave_year = 2026
         order by employee_id
         limit 1`,
      )
      .get() as { employeeId: string; version: number };
    const body = {
      daysDelta: 1,
      note: "Verified opening balance correction",
      version: employee.version,
      year: 2026,
    };

    const viewerResponse = await adjustAnnualLeaveBalance(
      apiRequest(
        `/api/v1/annual-leave/balances/${employee.employeeId}/adjustments`,
        { body, method: "POST", token: tokens.viewer },
      ),
      { params: Promise.resolve({ employeeId: employee.employeeId }) },
    );
    expect(viewerResponse.status).toBe(403);

    const managerResponse = await adjustAnnualLeaveBalance(
      apiRequest(
        `/api/v1/annual-leave/balances/${employee.employeeId}/adjustments`,
        { body, method: "POST", token: tokens.manager },
      ),
      { params: Promise.resolve({ employeeId: employee.employeeId }) },
    );
    expect(managerResponse.status).toBe(403);

    const directorResponse = await adjustAnnualLeaveBalance(
      apiRequest(
        `/api/v1/annual-leave/balances/${employee.employeeId}/adjustments`,
        { body, method: "POST", token: tokens.director },
      ),
      { params: Promise.resolve({ employeeId: employee.employeeId }) },
    );
    expect(directorResponse.status).toBe(200);
  });

  it("allows only a same-origin director to change workflow settings", async () => {
    const managerResponse = await updateWorkflowSettings(
      apiRequest("/api/v1/settings/workflow", {
        body: { approvalMode: "supervisor_then_director" },
        method: "PATCH",
        token: tokens.manager,
      }),
    );
    expect(managerResponse.status).toBe(403);

    const crossOriginResponse = await updateWorkflowSettings(
      apiRequest("/api/v1/settings/workflow", {
        body: { approvalMode: "supervisor_then_director" },
        method: "PATCH",
        origin: "https://attacker.example",
        token: tokens.director,
      }),
    );
    expect(crossOriginResponse.status).toBe(403);

    const directorResponse = await updateWorkflowSettings(
      apiRequest("/api/v1/settings/workflow", {
        body: { approvalMode: "supervisor_then_director" },
        method: "PATCH",
        token: tokens.director,
      }),
    );
    expect(directorResponse.status).toBe(200);
    await expect(directorResponse.json()).resolves.toMatchObject({
      data: { approvalMode: "supervisor_then_director" },
    });

    const persistedResponse = await getWorkflowSettings(
      apiRequest("/api/v1/settings/workflow", { token: tokens.director }),
    );
    expect(persistedResponse.status).toBe(200);
    await expect(persistedResponse.json()).resolves.toMatchObject({
      data: { approvalMode: "supervisor_then_director" },
    });
  });

  it("lets a director create a forced-change account", async () => {
    const response = await createUser(
      apiRequest("/api/v1/users", {
        body: {
          displayName: "Sample Viewer Alpha",
          email: "viewer.alpha@example.test",
          password: "Temporary-password-2026",
          role: "viewer",
        },
        method: "POST",
        token: tokens.director,
      }),
    );
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        user: {
          email: "viewer.alpha@example.test",
          mustChangePassword: true,
          role: "viewer",
        },
      },
    });
  });

  it("allows HR managers and directors to add and archive roster employees", async () => {
    const body = {
      aliases: [],
      departmentCode: "nursing",
      displayName: "Sample Dental Assistant Echo",
      email: "assistant.echo@example.test",
      specialty: null,
    };
    expect(
      (
        await createEmployee(
          apiRequest("/api/v1/employees", {
            body,
            method: "POST",
            token: tokens.manager,
          }),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await createEmployee(
          apiRequest("/api/v1/employees", {
            body,
            method: "POST",
            origin: "https://attacker.example",
            token: tokens.director,
          }),
        )
      ).status,
    ).toBe(403);

    const response = await createEmployee(
      apiRequest("/api/v1/employees", {
        body,
        method: "POST",
        token: tokens.director,
      }),
    );
    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        employee: {
          departmentCode: "nursing",
          displayName: "Sample Dental Assistant Echo",
          isActive: true,
        },
      },
    });

    const hrCreateResponse = await createEmployee(
      apiRequest("/api/v1/employees", {
        body: {
          ...body,
          displayName: "Sample Dental Assistant Foxtrot",
          email: "assistant.foxtrot@example.test",
        },
        method: "POST",
        token: tokens.hr_manager,
      }),
    );
    expect(hrCreateResponse.status).toBe(201);
    const hrCreated = (await hrCreateResponse.json()) as {
      data: { employee: { id: string; version: number } };
    };

    const archiveResponse = await archiveEmployee(
      apiRequest(`/api/v1/employees/${hrCreated.data.employee.id}`, {
        body: { version: hrCreated.data.employee.version },
        method: "DELETE",
        token: tokens.hr_manager,
      }),
      { params: Promise.resolve({ id: hrCreated.data.employee.id }) },
    );
    expect(archiveResponse.status).toBe(200);
    await expect(archiveResponse.json()).resolves.toMatchObject({
      data: { employee: { isActive: false } },
    });
    expect(
      database
        .prepare("select is_active as isActive from employees where id = ?")
        .get(hrCreated.data.employee.id),
    ).toEqual({ isActive: 0 });
  });

  it("logs in generically, exposes the session, and revokes it on logout", async () => {
    const failedLogin = await login(
      apiRequest("/api/v1/auth/login", {
        body: { email: "viewer@example.com", password: "wrong-password" },
        method: "POST",
      }),
    );
    expect(failedLogin.status).toBe(401);

    const successfulLogin = await login(
      apiRequest("/api/v1/auth/login", {
        body: { email: "viewer@example.com", password: initialPassword },
        method: "POST",
      }),
    );
    expect(successfulLogin.status).toBe(200);
    expectActiveSessionCookie(successfulLogin);
    const token = sessionTokenFrom(successfulLogin);

    const sessionResponse = await getSession(
      apiRequest("/api/v1/auth/session", { token }),
    );
    expect(sessionResponse.status).toBe(200);

    const logoutResponse = await logout(
      apiRequest("/api/v1/auth/logout", { method: "POST", token }),
    );
    expect(logoutResponse.status).toBe(204);
    expectClearedSessionCookie(logoutResponse);
    expect(
      (await getSession(apiRequest("/api/v1/auth/session", { token }))).status,
    ).toBe(401);
  });

  it("blocks a forced-change account until password rotation succeeds", async () => {
    const user = await createLocalUser(database, {
      displayName: "Sample Viewer Bravo",
      email: "viewer.bravo@example.test",
      password: initialPassword,
      role: "viewer",
    });
    const authentication = await authenticateUser(
      database,
      user.email,
      initialPassword,
    );
    if (authentication.kind !== "authenticated") {
      throw new Error("Forced-change test account was not authenticated");
    }
    const oldToken = authentication.session.token;

    const blocked = await getCalendar(
      apiRequest("/api/v1/calendar?start=2026-07-01&end=2026-07-31", {
        token: oldToken,
      }),
    );
    expect(blocked.status).toBe(403);

    const changed = await changePassword(
      apiRequest("/api/v1/auth/change-password", {
        body: {
          currentPassword: initialPassword,
          newPassword: "A-new-private-password-2026",
        },
        method: "POST",
        token: oldToken,
      }),
    );
    expect(changed.status).toBe(200);
    expectActiveSessionCookie(changed);
    const newToken = sessionTokenFrom(changed);
    expect(
      (
        await getCalendar(
          apiRequest("/api/v1/calendar?start=2026-07-01&end=2026-07-31", {
            token: newToken,
          }),
        )
      ).status,
    ).toBe(200);
  });
});
