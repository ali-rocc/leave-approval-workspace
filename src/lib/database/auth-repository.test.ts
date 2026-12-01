import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  authenticateUser,
  changeOwnPassword,
  createLocalUser,
  getSessionByToken,
  listUsers,
  revokeUserSessions,
  resetLocalUserPassword,
  updateLocalUser,
  UserManagementError,
} from "@/lib/database/auth-repository";
import { storeLeaveRequest } from "@/lib/database/leave-request-repository";

const migrationsDirectory = path.resolve(process.cwd(), "database/migrations");
const migrationSql = fs
  .readdirSync(migrationsDirectory)
  .filter((fileName) => fileName.endsWith(".sql"))
  .sort()
  .map((fileName) =>
    fs.readFileSync(path.join(migrationsDirectory, fileName), "utf8"),
  )
  .join("\n");

const initialTime = new Date("2026-07-23T07:00:00.000Z");
let database: DatabaseSync;

beforeEach(() => {
  database = new DatabaseSync(":memory:");
  database.exec("pragma foreign_keys = on");
  database.exec(migrationSql);
});

afterEach(() => database.close());

async function createDirector(email = "director.alpha@example.test") {
  return createLocalUser(
    database,
    {
      displayName: "Sample Director Alpha",
      email,
      password: "Initial password 123",
      role: "director",
    },
    initialTime,
  );
}

describe("authentication repository", () => {
  it("creates normalized accounts without exposing password material", async () => {
    const user = await createLocalUser(
      database,
      {
        displayName: "  Sample Manager Alpha  ",
        email: "MANAGER.ALPHA@EXAMPLE.TEST",
        password: "Initial password 123",
        role: "manager",
      },
      initialTime,
    );

    expect(user).toMatchObject({
      displayName: "Sample Manager Alpha",
      email: "manager.alpha@example.test",
      isActive: true,
      mustChangePassword: true,
      role: "manager",
    });
    expect(JSON.stringify(listUsers(database))).not.toMatch(
      /passwordHash|passwordSalt|\"hash\"|\"salt\"/i,
    );
  });

  it("issues opaque 12-hour sessions and rejects expired sessions", async () => {
    await createDirector();
    const result = await authenticateUser(
      database,
      "DIRECTOR.ALPHA@example.test",
      "Initial password 123",
      initialTime,
    );

    expect(result.kind).toBe("authenticated");
    if (result.kind !== "authenticated") {
      return;
    }
    expect(result.session.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(
      getSessionByToken(database, result.session.token, initialTime),
    ).toEqual({
      expiresAt: "2026-07-23T19:00:00.000Z",
      user: expect.objectContaining({ email: "director.alpha@example.test" }),
    });
    expect(
      getSessionByToken(
        database,
        result.session.token,
        new Date("2026-07-23T19:00:00.000Z"),
      ),
    ).toBeNull();
  });

  it("throttles repeated failures without revealing whether a user exists", async () => {
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await expect(
        authenticateUser(
          database,
          "missing@example.com",
          "Incorrect password",
          initialTime,
        ),
      ).resolves.toEqual({ kind: "invalid" });
    }

    await expect(
      authenticateUser(
        database,
        "missing@example.com",
        "Incorrect password",
        initialTime,
      ),
    ).resolves.toEqual({ kind: "throttled", retryAfterSeconds: 900 });
    await expect(
      authenticateUser(
        database,
        "missing@example.com",
        "Any password here",
        new Date("2026-07-23T07:01:00.000Z"),
      ),
    ).resolves.toEqual({ kind: "throttled", retryAfterSeconds: 840 });
  });

  it("changes a password, clears the forced-change flag, and rotates sessions", async () => {
    const director = await createDirector();
    const login = await authenticateUser(
      database,
      director.email,
      "Initial password 123",
      initialTime,
    );
    expect(login.kind).toBe("authenticated");
    if (login.kind !== "authenticated") {
      return;
    }

    const changed = await changeOwnPassword(
      database,
      director.id,
      "Initial password 123",
      "Replacement password 456",
      new Date("2026-07-23T08:00:00.000Z"),
    );
    expect(changed.kind).toBe("changed");
    if (changed.kind !== "changed") {
      return;
    }

    expect(changed.session.user.mustChangePassword).toBe(false);
    expect(
      getSessionByToken(database, login.session.token, initialTime),
    ).toBeNull();
    expect(
      getSessionByToken(database, changed.session.token, initialTime),
    ).not.toBeNull();
    await expect(
      authenticateUser(
        database,
        director.email,
        "Initial password 123",
        new Date("2026-07-23T08:01:00.000Z"),
      ),
    ).resolves.toEqual({ kind: "invalid" });
  });

  it("forces another password change and revokes sessions after an admin reset", async () => {
    const director = await createDirector();
    const login = await authenticateUser(
      database,
      director.email,
      "Initial password 123",
      initialTime,
    );
    expect(login.kind).toBe("authenticated");
    if (login.kind !== "authenticated") {
      return;
    }

    const reset = await resetLocalUserPassword(
      database,
      director.id,
      "Temporary password 789",
      new Date("2026-07-23T08:00:00.000Z"),
    );
    expect(reset.mustChangePassword).toBe(true);
    expect(
      getSessionByToken(database, login.session.token, initialTime),
    ).toBeNull();
    await expect(
      authenticateUser(
        database,
        director.email,
        "Initial password 123",
        new Date("2026-07-23T08:01:00.000Z"),
      ),
    ).resolves.toEqual({ kind: "invalid" });
    const replacementLogin = await authenticateUser(
      database,
      director.email,
      "Temporary password 789",
      new Date("2026-07-23T08:02:00.000Z"),
    );
    expect(replacementLogin).toMatchObject({
      kind: "authenticated",
      session: { user: { mustChangePassword: true } },
    });
  });

  it("clears an account login throttle when an administrator resets its password", async () => {
    const director = await createDirector();
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await expect(
        authenticateUser(
          database,
          director.email,
          "Incorrect password",
          initialTime,
        ),
      ).resolves.toEqual({ kind: "invalid" });
    }
    await expect(
      authenticateUser(
        database,
        director.email,
        "Incorrect password",
        initialTime,
      ),
    ).resolves.toMatchObject({ kind: "throttled" });

    await resetLocalUserPassword(
      database,
      director.id,
      "Fresh temporary password 123",
      new Date("2026-07-23T07:01:00.000Z"),
    );
    await expect(
      authenticateUser(
        database,
        director.email,
        "Fresh temporary password 123",
        new Date("2026-07-23T07:01:01.000Z"),
      ),
    ).resolves.toMatchObject({
      kind: "authenticated",
      session: { user: { mustChangePassword: true } },
    });
  });

  it("prevents demotion or deactivation of the final active director", async () => {
    const first = await createDirector();

    for (const update of [{ role: "manager" as const }, { isActive: false }]) {
      try {
        updateLocalUser(database, first.id, update, initialTime);
        throw new Error("Expected the final-director update to fail");
      } catch (error) {
        expect(error).toBeInstanceOf(UserManagementError);
        expect((error as UserManagementError).code).toBe(
          "last_active_director",
        );
      }
    }

    await createDirector("director.bravo@example.test");
    expect(
      updateLocalUser(database, first.id, { isActive: false }, initialTime),
    ).toMatchObject({ isActive: false });
  });

  it("revokes sessions when role-sensitive account fields change", async () => {
    await createDirector();
    const manager = await createLocalUser(
      database,
      {
        displayName: "Sample Manager Alpha",
        email: "manager.alpha@example.test",
        password: "Initial password 123",
        role: "manager",
      },
      initialTime,
    );
    const login = await authenticateUser(
      database,
      manager.email,
      "Initial password 123",
      initialTime,
    );
    expect(login.kind).toBe("authenticated");
    if (login.kind !== "authenticated") {
      return;
    }

    updateLocalUser(database, manager.id, { role: "viewer" }, initialTime);
    expect(
      getSessionByToken(database, login.session.token, initialTime),
    ).toBeNull();
  });

  it("requires department reassignment before a manager can be demoted or deactivated", async () => {
    const director = await createDirector();
    const manager = await createLocalUser(
      database,
      {
        displayName: "Sample Department Manager",
        email: "department.manager@example.test",
        password: "Initial password 123",
        role: "manager",
      },
      initialTime,
    );
    database
      .prepare(
        `update department_manager_assignments
         set manager_user_id = ?, updated_by_user_id = ?, version = 2
         where department_code = 'nursing'`,
      )
      .run(manager.id, director.id);

    for (const update of [{ role: "viewer" as const }, { isActive: false }]) {
      expect(() =>
        updateLocalUser(database, manager.id, update, initialTime),
      ).toThrowError(
        expect.objectContaining({ code: "manager_has_departments" }),
      );
    }

    database
      .prepare(
        `update department_manager_assignments
         set manager_user_id = null, version = 3
         where department_code = 'nursing'`,
      )
      .run();
    expect(
      updateLocalUser(database, manager.id, { role: "viewer" }, initialTime),
    ).toMatchObject({ role: "viewer" });
  });

  it("atomically clears audited fallback assignments after explicit director confirmation", async () => {
    const director = await createDirector();
    const manager = await createLocalUser(
      database,
      {
        displayName: "Sample Department Supervisor",
        email: "department.supervisor@example.test",
        password: "Initial password 123",
        role: "manager",
      },
      initialTime,
    );
    database
      .prepare(
        `update department_manager_assignments
         set manager_user_id = ?, updated_by_user_id = ?, version = 2
         where department_code in ('nursing', 'radiology')`,
      )
      .run(manager.id, director.id);

    const stored = storeLeaveRequest(database, {
      departmentCode: "nursing",
      employeeEmail: "test.employee@example.test",
      employeeName: "Sample Employee",
      endDate: "2026-08-10",
      endTime: null,
      externalRequestId: "auth-test:pending-supervisor-snapshot",
      leaveCategory: "Sick Leave",
      leaveType: "full_day",
      notes: "",
      reason: "Test request",
      source: "google_forms",
      startDate: "2026-08-10",
      startTime: null,
      submittedAt: "2026-08-03T08:00:00.000Z",
      supervisorEmail: manager.email,
    });
    expect(stored.kind).toBe("created");
    if (stored.kind !== "created") return;
    expect(
      database
        .prepare(
          "select assigned_manager_user_id from leave_requests where id = ?",
        )
        .get(stored.request.id),
    ).toEqual({ assigned_manager_user_id: manager.id });

    const login = await authenticateUser(
      database,
      manager.email,
      "Initial password 123",
      initialTime,
    );
    expect(login.kind).toBe("authenticated");
    if (login.kind !== "authenticated") return;

    expect(
      updateLocalUser(
        database,
        manager.id,
        { isActive: false, unassignDepartments: true },
        initialTime,
        director.id,
      ),
    ).toMatchObject({ isActive: false });

    expect(
      database
        .prepare(
          `select department_code, manager_user_id, updated_by_user_id, version
           from department_manager_assignments
           where department_code in ('nursing', 'radiology')
           order by department_code`,
        )
        .all(),
    ).toEqual([
      {
        department_code: "nursing",
        manager_user_id: null,
        updated_by_user_id: director.id,
        version: 3,
      },
      {
        department_code: "radiology",
        manager_user_id: null,
        updated_by_user_id: director.id,
        version: 3,
      },
    ]);
    expect(
      database
        .prepare(
          `select department_code, previous_manager_user_id,
             new_manager_user_id, actor_user_id
           from department_manager_assignment_events
           where previous_manager_user_id = ?
           order by department_code`,
        )
        .all(manager.id),
    ).toEqual([
      {
        actor_user_id: director.id,
        department_code: "nursing",
        new_manager_user_id: null,
        previous_manager_user_id: manager.id,
      },
      {
        actor_user_id: director.id,
        department_code: "radiology",
        new_manager_user_id: null,
        previous_manager_user_id: manager.id,
      },
    ]);
    expect(
      database
        .prepare(
          "select assigned_manager_user_id from leave_requests where id = ?",
        )
        .get(stored.request.id),
    ).toEqual({ assigned_manager_user_id: manager.id });
    expect(
      getSessionByToken(database, login.session.token, initialTime),
    ).toBeNull();
  });

  it("revokes sessions on deactivation and never resurrects them on reactivation", async () => {
    await createDirector();
    const manager = await createLocalUser(
      database,
      {
        displayName: "Sample Manager Alpha",
        email: "manager.alpha@example.test",
        password: "Initial password 123",
        role: "manager",
      },
      initialTime,
    );
    const login = await authenticateUser(
      database,
      manager.email,
      "Initial password 123",
      initialTime,
    );
    expect(login.kind).toBe("authenticated");
    if (login.kind !== "authenticated") return;

    updateLocalUser(database, manager.id, { isActive: false }, initialTime);
    expect(
      getSessionByToken(database, login.session.token, initialTime),
    ).toBeNull();
    await expect(
      authenticateUser(
        database,
        manager.email,
        "Initial password 123",
        initialTime,
      ),
    ).resolves.toEqual({ kind: "invalid" });

    updateLocalUser(database, manager.id, { isActive: true }, initialTime);
    expect(
      getSessionByToken(database, login.session.token, initialTime),
    ).toBeNull();
    await expect(
      authenticateUser(
        database,
        manager.email,
        "Initial password 123",
        initialTime,
      ),
    ).resolves.toMatchObject({ kind: "authenticated" });
  });

  it("supports explicit revocation of every active session for an account", async () => {
    const director = await createDirector();
    const first = await authenticateUser(
      database,
      director.email,
      "Initial password 123",
      initialTime,
    );
    const second = await authenticateUser(
      database,
      director.email,
      "Initial password 123",
      initialTime,
    );
    expect(first.kind).toBe("authenticated");
    expect(second.kind).toBe("authenticated");
    if (first.kind !== "authenticated" || second.kind !== "authenticated") {
      return;
    }

    expect(revokeUserSessions(database, director.id, initialTime)).toBe(2);
    expect(
      getSessionByToken(database, first.session.token, initialTime),
    ).toBeNull();
    expect(
      getSessionByToken(database, second.session.token, initialTime),
    ).toBeNull();
    expect(revokeUserSessions(database, director.id, initialTime)).toBe(0);
  });
});
