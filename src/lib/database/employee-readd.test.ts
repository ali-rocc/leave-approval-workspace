import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  archiveRosterEmployee,
  createRosterEmployee,
  EmployeeManagementError,
  updateRosterEmployee,
  getRosterEmployee,
} from "@/lib/database/employee-repository";
import type { CreateEmployeeInput } from "@/lib/domain/employee";

let database: DatabaseSync;

const nurseInput: CreateEmployeeInput = {
  aliases: ["Sample Nurse Alpha"],
  birthDate: "1990-08-02",
  departmentCode: "nursing",
  displayName: "Sample Nurse Alpha",
  email: "nurse.alpha@example.test",
};

function createSchema(target: DatabaseSync): void {
  target.exec(`
    create table departments (
      code text primary key,
      name text not null,
      is_active integer not null
    );
    create table department_limits (
      department_code text primary key,
      staff_count integer not null default 1
    );
    create table employees (
      id text primary key,
      display_name text not null,
      email text,
      birth_date text,
      department_code text not null,
      is_active integer not null default 1,
      archived_at text,
      version integer not null default 1,
      created_by_user_id text,
      updated_by_user_id text,
      created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
    create unique index employees_email_unique
      on employees (lower(email)) where email is not null;
    create unique index employees_department_name_unique
      on employees (department_code, lower(display_name));
    create table employee_aliases (
      employee_id text not null,
      alias text not null,
      normalized_alias text not null,
      unique (employee_id, normalized_alias)
    );
    create table doctors (
      code text primary key,
      display_name text not null,
      specialty text,
      source_note text,
      is_active integer not null,
      employee_id text not null unique
    );
    create table doctor_aliases (
      normalized_alias text primary key,
      doctor_code text not null
    );
    create table employee_roster_actions (
      id text primary key,
      employee_id text not null,
      action text not null,
      actor_user_id text not null,
      before_snapshot text,
      after_snapshot text
    );
    create table leave_requests (
      id text primary key,
      employee_name text not null,
      employee_email text not null,
      department_code text not null,
      employee_id text
    );
  `);
  target
    .prepare("insert into departments (code, name, is_active) values (?, ?, 1)")
    .run("nursing", "Nursing");
  target
    .prepare("insert into departments (code, name, is_active) values (?, ?, 1)")
    .run("doctors", "Doctors");
  target
    .prepare("insert into department_limits (department_code) values (?)")
    .run("nursing");
  target
    .prepare("insert into department_limits (department_code) values (?)")
    .run("doctors");
}

beforeEach(() => {
  database = new DatabaseSync(":memory:");
  createSchema(database);
});

afterEach(() => database.close());

describe("employee department changes", () => {
  beforeEach(() => {
    database.exec(
      "insert into departments values ('hr','HR',1),('inactive','Inactive',0); insert into department_limits values ('hr',0)",
    );
  });
  it("keeps identity and request department, links old history, updates staffing and audits the move", () => {
    const employee = createRosterEmployee(database, nurseInput, "director-1");
    database
      .prepare(
        "insert into leave_requests values ('history',?,?,'nursing',null)",
      )
      .run(employee.displayName, employee.email);
    const updated = updateRosterEmployee(
      database,
      employee.id,
      { departmentCode: "hr", version: employee.version },
      "director-1",
    );
    expect(updated).toMatchObject({
      id: employee.id,
      departmentCode: "hr",
      departmentCodes: ["hr"],
      email: employee.email,
      birthDate: employee.birthDate,
      version: employee.version + 1,
    });
    expect(
      database
        .prepare(
          "select department_code,employee_id from leave_requests where id='history'",
        )
        .get(),
    ).toMatchObject({ department_code: "nursing", employee_id: employee.id });
    expect(
      database
        .prepare(
          "select department_code,staff_count from department_limits where department_code in ('nursing','hr') order by department_code",
        )
        .all(),
    ).toEqual([
      { department_code: "hr", staff_count: 1 },
      // The legacy SQLite cache retains a minimum of one; runtime headcounts
      // and Postgres use the actual active membership count.
      { department_code: "nursing", staff_count: 1 },
    ]);
    const action = database
      .prepare(
        "select before_snapshot,after_snapshot from employee_roster_actions where action='update'",
      )
      .get() as { before_snapshot: string; after_snapshot: string };
    expect(JSON.parse(action.before_snapshot).departmentCode).toBe("nursing");
    expect(JSON.parse(action.after_snapshot).departmentCode).toBe("hr");
  });
  it.each(["missing", "inactive"])(
    "rejects %s department and rolls back other edits",
    (departmentCode) => {
      const employee = createRosterEmployee(database, nurseInput, "director-1");
      expect(() =>
        updateRosterEmployee(
          database,
          employee.id,
          {
            departmentCode,
            email: "changed@example.test",
            version: employee.version,
          },
          "director-1",
        ),
      ).toThrow(/department/i);
      expect(getRosterEmployee(database, employee.id)).toEqual(employee);
    },
  );
  it("rejects duplicates and stale versions without moving the employee", () => {
    const employee = createRosterEmployee(database, nurseInput, "director-1");
    createRosterEmployee(
      database,
      { ...nurseInput, departmentCode: "hr", email: "second@example.test" },
      "director-1",
    );
    expect(() =>
      updateRosterEmployee(
        database,
        employee.id,
        { departmentCode: "hr", version: employee.version },
        "director-1",
      ),
    ).toThrow(/name already exists/);
    expect(() =>
      updateRosterEmployee(
        database,
        employee.id,
        { departmentCode: "hr", version: employee.version + 1 },
        "director-1",
      ),
    ).toThrow(/another session/);
    expect(getRosterEmployee(database, employee.id)).toEqual(employee);
  });
  it("requires a separate review for Doctors transfers", () => {
    const employee = createRosterEmployee(database, nurseInput, "director-1");
    expect(() =>
      updateRosterEmployee(
        database,
        employee.id,
        { departmentCode: "doctors", version: employee.version },
        "director-1",
      ),
    ).toThrow(/schedule review/);
    expect(getRosterEmployee(database, employee.id)).toEqual(employee);
  });
});

describe("employee re-add behavior", () => {
  it("restores the archived row instead of inserting a duplicate", () => {
    const created = createRosterEmployee(database, nurseInput, "director-1");
    const archived = archiveRosterEmployee(
      database,
      created.id,
      created.version,
      "director-1",
    );

    const restored = createRosterEmployee(
      database,
      {
        ...nurseInput,
        aliases: [...nurseInput.aliases, "Nurse Alpha"],
        displayName: "Sample Nurse Alpha Updated",
      },
      "director-1",
    );

    expect(restored.id).toBe(created.id);
    expect(restored.isActive).toBe(true);
    expect(restored.archivedAt).toBeNull();
    expect(restored.version).toBe(archived.version + 1);
    expect(restored.displayName).toBe("Sample Nurse Alpha Updated");

    const employeeCount = database
      .prepare("select count(*) as count from employees")
      .get() as { count: number };
    expect(employeeCount.count).toBe(1);

    const actions = database
      .prepare("select action from employee_roster_actions order by rowid")
      .all() as unknown as Array<{ action: string }>;
    expect(actions.map(({ action }) => action)).toEqual([
      "create",
      "archive",
      "restore",
    ]);
  });

  it("continues to reject an active duplicate email", () => {
    createRosterEmployee(database, nurseInput, "director-1");

    expect(() =>
      createRosterEmployee(
        database,
        { ...nurseInput, displayName: "Different Name" },
        "director-1",
      ),
    ).toThrowError(EmployeeManagementError);

    try {
      createRosterEmployee(
        database,
        { ...nurseInput, displayName: "Different Name" },
        "director-1",
      );
    } catch (error) {
      expect(error).toMatchObject({ code: "employee_email_exists" });
    }
  });

  it("does not restore an archived name when the email is different", () => {
    const created = createRosterEmployee(database, nurseInput, "director-1");
    archiveRosterEmployee(database, created.id, created.version, "director-1");

    try {
      createRosterEmployee(
        database,
        { ...nurseInput, email: "someone.else@example.test" },
        "director-1",
      );
      throw new Error("Expected archived-name conflict");
    } catch (error) {
      expect(error).toMatchObject({ code: "employee_name_exists" });
    }

    const row = database
      .prepare("select is_active from employees where id = ?")
      .get(created.id) as { is_active: number };
    expect(row.is_active).toBe(0);
  });

  it("reactivates the linked doctor record", () => {
    const doctorInput: CreateEmployeeInput = {
      aliases: ["Dr Sample"],
      birthDate: null,
      departmentCode: "doctors",
      displayName: "Dr Sample Alpha",
      email: "doctor.alpha@example.test",
      specialty: "General Dentistry",
    };
    const created = createRosterEmployee(database, doctorInput, "director-1");
    const archived = archiveRosterEmployee(
      database,
      created.id,
      created.version,
      "director-1",
    );

    const restored = createRosterEmployee(
      database,
      { ...doctorInput, specialty: "Orthodontics" },
      "director-1",
    );

    expect(restored.id).toBe(created.id);
    expect(restored.version).toBe(archived.version + 1);
    const doctor = database
      .prepare("select is_active, specialty from doctors where employee_id = ?")
      .get(created.id) as { is_active: number; specialty: string };
    expect(doctor).toEqual({ is_active: 1, specialty: "Orthodontics" });
  });
});
