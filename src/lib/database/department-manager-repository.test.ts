import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  listDepartmentManagerSettings,
  updateDepartmentManagerAssignment,
} from "@/lib/database/department-manager-repository";

const migrationSql = fs
  .readdirSync(path.resolve(process.cwd(), "database/migrations"))
  .filter((fileName) => fileName.endsWith(".sql"))
  .sort()
  .map((fileName) =>
    fs.readFileSync(
      path.resolve(process.cwd(), "database/migrations", fileName),
      "utf8",
    ),
  )
  .join("\n");

const directorId = "department-manager-test-director";
const managerAlphaId = "department-manager-test-alpha";
const managerBravoId = "department-manager-test-bravo";
const viewerId = "department-manager-test-viewer";
const inactiveManagerId = "department-manager-test-inactive";

let database: DatabaseSync;

function insertUser(input: {
  displayName: string;
  email: string;
  id: string;
  isActive?: boolean;
  role: "director" | "manager" | "viewer";
}): void {
  database
    .prepare(
      `
        insert into users (
          id, email, display_name, role, password_hash, password_salt,
          must_change_password, is_active
        ) values (?, ?, ?, ?, 'hash', 'salt', 0, ?)
      `,
    )
    .run(
      input.id,
      input.email,
      input.displayName,
      input.role,
      input.isActive === false ? 0 : 1,
    );
}

beforeEach(() => {
  database = new DatabaseSync(":memory:");
  database.exec("pragma foreign_keys = on");
  database.exec(migrationSql);
  insertUser({
    displayName: "Sample Director Alpha",
    email: "director.alpha@example.test",
    id: directorId,
    role: "director",
  });
  insertUser({
    displayName: "Sample Manager Alpha",
    email: "manager.alpha@example.test",
    id: managerAlphaId,
    role: "manager",
  });
  insertUser({
    displayName: "Sample Manager Bravo",
    email: "manager.bravo@example.test",
    id: managerBravoId,
    role: "manager",
  });
  insertUser({
    displayName: "Sample Viewer Alpha",
    email: "viewer.alpha@example.test",
    id: viewerId,
    role: "viewer",
  });
  insertUser({
    displayName: "Sample Inactive Manager",
    email: "manager.inactive@example.test",
    id: inactiveManagerId,
    isActive: false,
    role: "manager",
  });
});

afterEach(() => database.close());

describe("department manager repository", () => {
  it("lists every active department and only active manager options", () => {
    const settings = listDepartmentManagerSettings(database);
    const activeDepartments = database
      .prepare(
        `select code from departments
         where is_active = 1
         order by name collate nocase`,
      )
      .all() as unknown as Array<{ code: string }>;

    expect(
      settings.assignments.map(({ departmentCode }) => departmentCode),
    ).toEqual(activeDepartments.map(({ code }) => code));
    expect(settings.assignments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          departmentCode: "laboratory",
          employeeCount: 2,
          manager: null,
          updatedBy: null,
          version: 1,
        }),
      ]),
    );
    expect(settings.managers).toEqual([
      {
        displayName: "Sample Manager Alpha",
        email: "manager.alpha@example.test",
        id: managerAlphaId,
      },
      {
        displayName: "Sample Manager Bravo",
        email: "manager.bravo@example.test",
        id: managerBravoId,
      },
    ]);
  });

  it("assigns and clears a department manager with versioned audit events", () => {
    const assigned = updateDepartmentManagerAssignment(
      database,
      "laboratory",
      { managerUserId: managerAlphaId, version: 1 },
      directorId,
    );

    expect(assigned).toMatchObject({
      assignment: {
        departmentCode: "laboratory",
        manager: {
          displayName: "Sample Manager Alpha",
          email: "manager.alpha@example.test",
          id: managerAlphaId,
        },
        updatedBy: {
          displayName: "Sample Director Alpha",
          email: "director.alpha@example.test",
          id: directorId,
        },
        version: 2,
      },
      kind: "ok",
    });

    const cleared = updateDepartmentManagerAssignment(
      database,
      "laboratory",
      { managerUserId: null, version: 2 },
      directorId,
    );
    expect(cleared).toMatchObject({
      assignment: {
        departmentCode: "laboratory",
        manager: null,
        version: 3,
      },
      kind: "ok",
    });
    expect(
      database
        .prepare(
          `select previous_manager_user_id, new_manager_user_id, actor_user_id
           from department_manager_assignment_events
           where department_code = ?
           order by created_at, rowid`,
        )
        .all("laboratory"),
    ).toEqual([
      {
        actor_user_id: directorId,
        new_manager_user_id: managerAlphaId,
        previous_manager_user_id: null,
      },
      {
        actor_user_id: directorId,
        new_manager_user_id: null,
        previous_manager_user_id: managerAlphaId,
      },
    ]);
  });

  it("rejects stale versions and invalid manager accounts without writing", () => {
    const assigned = updateDepartmentManagerAssignment(
      database,
      "radiology",
      { managerUserId: managerAlphaId, version: 1 },
      directorId,
    );
    expect(assigned).toMatchObject({ kind: "ok" });

    expect(
      updateDepartmentManagerAssignment(
        database,
        "radiology",
        { managerUserId: managerBravoId, version: 1 },
        directorId,
      ),
    ).toEqual({ kind: "conflict" });

    for (const invalidManagerId of [
      viewerId,
      inactiveManagerId,
      "missing-manager",
    ]) {
      expect(
        updateDepartmentManagerAssignment(
          database,
          "radiology",
          { managerUserId: invalidManagerId, version: 2 },
          directorId,
        ),
      ).toEqual({ kind: "invalid_manager" });
    }

    expect(
      database
        .prepare(
          `select manager_user_id, version
           from department_manager_assignments
           where department_code = 'radiology'`,
        )
        .get(),
    ).toEqual({ manager_user_id: managerAlphaId, version: 2 });
    expect(
      database
        .prepare(
          `select count(*) as count
           from department_manager_assignment_events
           where department_code = 'radiology'`,
        )
        .get(),
    ).toEqual({ count: 1 });
  });

  it("keeps assignment audit events immutable", () => {
    updateDepartmentManagerAssignment(
      database,
      "reception",
      { managerUserId: managerAlphaId, version: 1 },
      directorId,
    );

    expect(() =>
      database
        .prepare(
          `update department_manager_assignment_events
           set actor_user_id = ?
           where department_code = 'reception'`,
        )
        .run(managerBravoId),
    ).toThrow("Department manager assignment events are immutable");
    expect(() =>
      database
        .prepare(
          `delete from department_manager_assignment_events
           where department_code = 'reception'`,
        )
        .run(),
    ).toThrow("Department manager assignment events are immutable");
  });

  it("prevents demotion or deactivation until a manager's departments are cleared", () => {
    updateDepartmentManagerAssignment(
      database,
      "sterilization",
      { managerUserId: managerAlphaId, version: 1 },
      directorId,
    );

    expect(() =>
      database
        .prepare("update users set role = 'viewer' where id = ?")
        .run(managerAlphaId),
    ).toThrow("manager_has_departments");
    expect(() =>
      database
        .prepare("update users set is_active = 0 where id = ?")
        .run(managerAlphaId),
    ).toThrow("manager_has_departments");
    expect(
      database
        .prepare("select role, is_active from users where id = ?")
        .get(managerAlphaId),
    ).toEqual({ is_active: 1, role: "manager" });

    expect(
      updateDepartmentManagerAssignment(
        database,
        "sterilization",
        { managerUserId: null, version: 2 },
        directorId,
      ),
    ).toMatchObject({ kind: "ok" });
    expect(() =>
      database
        .prepare("update users set role = 'viewer', is_active = 0 where id = ?")
        .run(managerAlphaId),
    ).not.toThrow();
  });
});
