import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const migrationsDirectory = path.resolve(process.cwd(), "database/migrations");
const migrationScripts = fs
  .readdirSync(migrationsDirectory)
  .filter((fileName) => fileName.endsWith(".sql"))
  .sort()
  .map((fileName) =>
    fs.readFileSync(path.join(migrationsDirectory, fileName), "utf8"),
  );
const migrationSql = migrationScripts.join("\n");

let database: DatabaseSync;

beforeEach(() => {
  database = new DatabaseSync(":memory:");
  database.exec("pragma foreign_keys = on");
  database.exec(migrationSql);
});

afterEach(() => {
  database.close();
});

describe("SQLite baseline migration", () => {
  it("creates and seeds the configurable leave types", () => {
    const leaveTypes = database
      .prepare("select code from leave_types order by display_order")
      .all() as Array<{ code: string }>;

    expect(leaveTypes.map(({ code }) => code)).toEqual([
      "full_day",
      "one_hour_start_of_shift",
      "one_hour_end_of_shift",
      "two_hour_start_of_shift",
      "two_hour_end_of_shift",
      "excuse_30_minutes",
      "excuse_60_minutes",
      "excuse_90_minutes",
      "excuse_120_minutes",
    ]);
  });

  it("seeds the supplied department list", () => {
    const departments = database
      .prepare("select code from departments order by code")
      .all() as Array<{
      code: string;
    }>;

    expect(departments.map(({ code }) => code)).toEqual([
      "doctors",
      "laboratory",
      "nursing",
      "radiology",
      "reception",
      "sterilization",
    ]);
  });

  it("seeds director-editable calendar categories and coverage limits", () => {
    const categories = database
      .prepare(
        "select code, color, is_active from leave_categories order by display_order",
      )
      .all() as Array<{ code: string; color: string; is_active: number }>;
    const departmentLimitCount = database
      .prepare("select count(*) as count from department_limits")
      .get() as { count: number };
    const departmentColors = database
      .prepare("select color from department_limits")
      .all() as Array<{ color: string }>;
    const staffTotal = database
      .prepare("select sum(staff_count) as count from department_limits")
      .get() as { count: number };
    const calendarPreferences = database
      .prepare(
        "select week_starts_on, highlight_friday from calendar_preferences where id = 1",
      )
      .get() as { highlight_friday: number; week_starts_on: number };

    expect(categories.map(({ code }) => code)).toEqual([
      "sick_leave",
      "annual_leave",
      "emergency_leave",
      "scientific_leave",
      "maternity_leave",
      "bereavement_leave",
      "unpaid_leave",
      "marriage_leave",
      "excuse",
      "permission",
      "other",
    ]);
    expect(categories.every(({ color }) => /^#[a-f0-9]{6}$/.test(color))).toBe(
      true,
    );
    expect(
      categories
        .filter(({ code, is_active }) => code !== "excuse" && is_active === 1)
        .map(({ code }) => code),
    ).toEqual([
      "sick_leave",
      "annual_leave",
      "emergency_leave",
      "scientific_leave",
      "maternity_leave",
      "bereavement_leave",
      "unpaid_leave",
      "marriage_leave",
    ]);
    expect(
      categories
        .filter(({ code }) => code === "permission" || code === "other")
        .every(({ is_active }) => is_active === 0),
    ).toBe(true);
    expect(departmentLimitCount.count).toBe(6);
    expect(
      departmentColors.every(({ color }) => /^#[a-f0-9]{6}$/.test(color)),
    ).toBe(true);
    expect(staffTotal.count).toBe(21);
    expect(calendarPreferences).toEqual({
      highlight_friday: 1,
      week_starts_on: 6,
    });
  });

  it("enforces the structured excuse duration and replacement shape", () => {
    const insert = database.prepare(`
      insert into leave_requests (
        id, external_request_id, employee_id, employee_name, employee_email,
        department_code, leave_type_code, leave_category, start_date, end_date,
        start_time, end_time, reason, status, source, payload_hash, submitted_at,
        request_kind, replacement_availability, replacement_details
      ) values (
        @id, @externalId, 'nursing:sample_alpha', 'Typed differently',
        'assistant.alpha@example.test', 'nursing', @leaveType, 'Excuse',
        '2026-08-03', '2026-08-03', '09:00', @endTime, 'Appointment',
        'pending', 'google_forms_excuse',
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        '2026-08-01T09:00:00.000Z', 'excuse', @replacement, @details
      )
    `);

    expect(() =>
      insert.run({
        details: null,
        endTime: "09:30",
        externalId: "excuse:valid",
        id: "excuse-valid",
        leaveType: "excuse_30_minutes",
        replacement: "yes",
      }),
    ).not.toThrow();
    expect(() =>
      insert.run({
        details: null,
        endTime: "09:45",
        externalId: "excuse:bad-duration",
        id: "excuse-bad-duration",
        leaveType: "excuse_30_minutes",
        replacement: "yes",
      }),
    ).toThrow(/invalid excuse request shape/);
    expect(() =>
      insert.run({
        details: null,
        endTime: "10:00",
        externalId: "excuse:missing-other",
        id: "excuse-missing-other",
        leaveType: "excuse_60_minutes",
        replacement: "other",
      }),
    ).toThrow(/invalid excuse request shape/);
  });

  it("seeds the English doctor roster and weekly attendance schedule", () => {
    const doctorCount = database
      .prepare("select count(*) as count from doctors")
      .get() as { count: number };
    const scheduleCount = database
      .prepare("select count(*) as count from doctor_schedule_entries")
      .get() as { count: number };
    const alternatingCount = database
      .prepare(
        "select count(*) as count from doctor_schedule_entries where recurrence = 'alternating'",
      )
      .get() as { count: number };

    expect(doctorCount.count).toBe(8);
    expect(scheduleCount.count).toBe(18);
    expect(alternatingCount.count).toBe(2);
  });

  it("seeds the complete employee directory and links every doctor profile", () => {
    const rosterCount = database
      .prepare("select count(*) as count from employees")
      .get() as { count: number };
    const activeByDepartment = database
      .prepare(
        `
          select department_code, count(*) as count
          from employees
          where is_active = 1
          group by department_code
          order by department_code
        `,
      )
      .all();
    const unlinkedDoctors = database
      .prepare(
        `
          select count(*) as count
          from doctors d
          left join employees e on e.id = d.employee_id
          where e.id is null or e.department_code <> 'doctors'
        `,
      )
      .get() as { count: number };

    expect(rosterCount.count).toBe(21);
    expect(activeByDepartment).toEqual([
      { count: 8, department_code: "doctors" },
      { count: 2, department_code: "laboratory" },
      { count: 4, department_code: "nursing" },
      { count: 2, department_code: "radiology" },
      { count: 3, department_code: "reception" },
      { count: 2, department_code: "sterilization" },
    ]);
    expect(unlinkedDoctors.count).toBe(0);
    expect(
      database
        .prepare("pragma table_info(leave_requests)")
        .all()
        .some((column) => (column as { name: string }).name === "employee_id"),
    ).toBe(true);
  });

  it("requires normalized employee emails at the database boundary", () => {
    const invalidEmailCount = database
      .prepare(
        `
          select count(*) as count
          from employees
          where email is null or email <> lower(trim(email))
        `,
      )
      .get() as { count: number };

    expect(invalidEmailCount.count).toBe(0);
    expect(() =>
      database
        .prepare(
          `
            insert into employees (
              id, display_name, email, department_code
            ) values (
              'nursing:missing_email_test', 'Sample Missing Email', null,
              'nursing'
            )
          `,
        )
        .run(),
    ).toThrow("Employee email is required");
    expect(() =>
      database
        .prepare(
          `
            insert into employees (
              id, display_name, email, department_code
            ) values (
              'nursing:uppercase_email_test', 'Sample Uppercase Email',
              'UPPERCASE@EXAMPLE.TEST', 'nursing'
            )
          `,
        )
        .run(),
    ).toThrow("Employee email must be normalized");
  });

  it("seeds synthetic aliases and keeps the clinic Friday-free", () => {
    const aliases = database
      .prepare(
        "select normalized_alias from doctor_aliases where doctor_code = 'sample_alpha' order by normalized_alias",
      )
      .all() as Array<{ normalized_alias: string }>;
    const alphaSchedule = database
      .prepare(
        "select weekday, clinics from doctor_schedule_entries where doctor_code = 'sample_alpha' order by weekday",
      )
      .all() as Array<{ clinics: string; weekday: number }>;
    const fridayScheduleCount = database
      .prepare(
        "select count(*) as count from doctor_schedule_entries where weekday = 5",
      )
      .get() as { count: number };

    expect(aliases.map(({ normalized_alias }) => normalized_alias)).toEqual(
      expect.arrayContaining(["sample alpha", "sample alfa", "doctor alpha"]),
    );
    expect(alphaSchedule.map(({ weekday }) => weekday)).toEqual([1, 3, 6]);
    expect(alphaSchedule.find(({ weekday }) => weekday === 6)?.clinics).toBe(
      "Room 1",
    );
    expect(fridayScheduleCount.count).toBe(0);
  });

  it("seeds confirmed aliases across the complete doctor roster", () => {
    const doctorsWithoutAliasCoverage = database
      .prepare(
        `
          select d.code, count(a.normalized_alias) as alias_count
          from doctors d
          left join doctor_aliases a on a.doctor_code = d.code
          where d.is_active = 1
          group by d.code
          having count(a.normalized_alias) < 3
        `,
      )
      .all();
    const aliases = database
      .prepare("select normalized_alias from doctor_aliases")
      .all() as Array<{ normalized_alias: string }>;
    const unexpectedAliasCount = aliases.filter(
      ({ normalized_alias }) =>
        !/^(?:(?:sample|dr sample|doctor) [a-z]+|dr alpha|alpha dentist)$/u.test(
          normalized_alias,
        ),
    ).length;

    expect(doctorsWithoutAliasCoverage).toEqual([]);
    expect(unexpectedAliasCount).toBe(0);
    expect(
      new Set(aliases.map(({ normalized_alias }) => normalized_alias)).size,
    ).toBe(aliases.length);
  });

  it("enforces idempotency and records the initial status", () => {
    const insertRequest = database.prepare(`
      insert into leave_requests (
        id, external_request_id, employee_name, employee_email, department_code,
        leave_type_code, start_date, end_date, start_time, end_time, reason, status,
        source, payload_hash, submitted_at
      ) values (
        @id, @externalRequestId, @employeeName, @employeeEmail, @departmentCode,
        @leaveTypeCode, @startDate, @endDate, null, null, @reason, 'pending',
        @source, @payloadHash, @submittedAt
      )
    `);
    const request = {
      departmentCode: "laboratory",
      employeeEmail: "laboratory.alpha@example.test",
      employeeName: "Sample Laboratory Alpha",
      endDate: "2026-08-14",
      externalRequestId: "sheet:42",
      id: "018f1f4e-0b42-7a35-a01f-000000000001",
      leaveTypeCode: "full_day",
      payloadHash: "a".repeat(64),
      reason: "Annual leave",
      source: "google_forms",
      startDate: "2026-08-10",
      submittedAt: "2026-07-22T07:30:00.000Z",
    };

    insertRequest.run(request);

    expect(() => insertRequest.run({ ...request, id: "another-id" })).toThrow();
    expect(
      database
        .prepare("select new_status from leave_request_status_history")
        .get(),
    ).toEqual({ new_status: "pending" });
  });

  it("locks workflow preferences and new requests to the three-stage workflow", () => {
    expect(
      database
        .prepare("select approval_mode from workflow_preferences where id = 1")
        .get(),
    ).toEqual({ approval_mode: "supervisor_then_director" });

    database
      .prepare(
        `
          insert into leave_requests (
            id, external_request_id, employee_name, employee_email,
            department_code, leave_type_code, start_date, end_date, reason,
            status, source, payload_hash, submitted_at
          ) values (
            'approval-default', 'sheet:approval-default', 'Employee',
            'employee@example.com', 'laboratory', 'full_day', '2026-08-10',
            '2026-08-10', 'Reason', 'pending', 'google_forms', ?,
            '2026-07-22T07:30:00.000Z'
          )
        `,
      )
      .run("c".repeat(64));

    expect(
      database
        .prepare(
          `
            select approval_mode, approval_cycle, version, supervisor_email,
              assigned_manager_user_id
            from leave_requests where id = 'approval-default'
          `,
        )
        .get(),
    ).toEqual({
      approval_cycle: 1,
      approval_mode: "supervisor_then_director",
      assigned_manager_user_id: null,
      supervisor_email: null,
      version: 1,
    });

    expect(() =>
      database
        .prepare(
          "update workflow_preferences set approval_mode = 'manager_one_step' where id = 1",
        )
        .run(),
    ).toThrow("The three-stage approval workflow is required");
  });

  it("supports HR accounts and requires stage-specific approval evidence", () => {
    const insertUser = database.prepare(
      `
        insert into users (
          id, email, display_name, role, password_hash, password_salt,
          must_change_password, is_active
        ) values (?, ?, ?, ?, 'hash', 'salt', 0, 1)
      `,
    );
    insertUser.run(
      "three-stage-supervisor",
      "supervisor@example.test",
      "Sample Direct Supervisor",
      "manager",
    );
    insertUser.run(
      "three-stage-hr",
      "hr@example.test",
      "Sample HR Manager",
      "hr_manager",
    );

    database
      .prepare(
        `
          insert into leave_requests (
            id, external_request_id, employee_name, employee_email,
            department_code, leave_type_code, start_date, end_date, reason,
            status, source, payload_hash, submitted_at
          ) values (
            'three-stage-request', 'sheet:three-stage-request', 'Employee',
            'employee@example.test', 'laboratory', 'full_day', '2026-08-10',
            '2026-08-10', 'Reason', 'pending', 'google_forms', ?,
            '2026-07-22T07:30:00.000Z'
          )
        `,
      )
      .run("f".repeat(64));

    const insertAction = database.prepare(
      `
        insert into approval_actions (
          leave_request_id, approval_cycle, stage, action, actor_user_id,
          coverage_confirmed, balance_verified
        ) values (?, 1, ?, 'approve', ?, ?, ?)
      `,
    );

    expect(() =>
      insertAction.run(
        "three-stage-request",
        "supervisor_review",
        "three-stage-supervisor",
        null,
        null,
      ),
    ).toThrow("supervisor approval requires confirmed coverage");
    expect(() =>
      insertAction.run(
        "three-stage-request",
        "supervisor_review",
        "three-stage-supervisor",
        1,
        null,
      ),
    ).not.toThrow();
    expect(() =>
      insertAction.run(
        "three-stage-request",
        "hr_review",
        "three-stage-hr",
        null,
        null,
      ),
    ).toThrow("HR approval requires verified leave or excuse balance");
    expect(() =>
      insertAction.run(
        "three-stage-request",
        "hr_review",
        "three-stage-hr",
        null,
        1,
      ),
    ).not.toThrow();
  });

  it("assigns the sole active manager to an unassigned in-progress two-stage request", () => {
    const upgraded = new DatabaseSync(":memory:");
    upgraded.exec("pragma foreign_keys = on");
    try {
      upgraded.exec(migrationScripts.slice(0, 12).join("\n"));
      upgraded
        .prepare(
          `
            insert into users (
              id, email, display_name, role, password_hash, password_salt,
              must_change_password, is_active
            ) values (
              'sole-manager', 'manager.alpha@example.test', 'Sample Manager Alpha',
              'manager', 'hash', 'salt', 0, 1
            )
          `,
        )
        .run();
      upgraded
        .prepare(
          `
            insert into leave_requests (
              id, external_request_id, employee_name, employee_email,
              department_code, leave_type_code, start_date, end_date, reason,
              status, source, payload_hash, submitted_at, approval_mode
            ) values (
              'unassigned-two-stage', 'sheet:unassigned-two-stage',
              'Sample Laboratory Alpha', 'laboratory.alpha@example.test', 'laboratory', 'full_day',
              '2026-08-10', '2026-08-10', 'Reason', 'pending',
              'google_forms', ?, '2026-07-23T08:00:00.000Z',
              'supervisor_then_director'
            )
          `,
        )
        .run("d".repeat(64));

      upgraded.exec(migrationScripts[12] ?? "");

      expect(
        upgraded
          .prepare(
            "select assigned_manager_user_id from leave_requests where id = 'unassigned-two-stage'",
          )
          .get(),
      ).toEqual({ assigned_manager_user_id: "sole-manager" });
    } finally {
      upgraded.close();
    }
  });

  it("backfills only unique doctor-name matches into the employee directory", () => {
    const upgraded = new DatabaseSync(":memory:");
    upgraded.exec("pragma foreign_keys = on");
    try {
      upgraded.exec(migrationScripts.slice(0, 14).join("\n"));
      const insert = upgraded.prepare(
        `
          insert into leave_requests (
            id, external_request_id, employee_name, employee_email,
            department_code, leave_type_code, start_date, end_date, reason,
            status, source, payload_hash, submitted_at
          ) values (?, ?, ?, ?, 'doctors', 'full_day', '2026-08-10',
            '2026-08-10', 'Reason', 'pending', 'google_forms', ?,
            '2026-07-23T08:00:00.000Z')
        `,
      );
      insert.run(
        "sample-full-name",
        "sheet:sample-full-name",
        "Dr Sample Alpha",
        "doctor.alpha.request@example.test",
        "a".repeat(64),
      );
      insert.run(
        "ambiguous-first-name",
        "sheet:ambiguous-first-name",
        "Dr Sample",
        "ambiguous@example.test",
        "b".repeat(64),
      );
      insert.run(
        "full-name-alias",
        "sheet:full-name-alias",
        "Sample Hotel",
        "doctor.hotel.request@example.test",
        "c".repeat(64),
      );

      upgraded.exec(migrationScripts[14] ?? "");

      expect(
        upgraded
          .prepare("select id, employee_id from leave_requests order by id")
          .all(),
      ).toEqual([
        { employee_id: null, id: "ambiguous-first-name" },
        { employee_id: "doctor:sample_hotel", id: "full-name-alias" },
        {
          employee_id: "doctor:sample_alpha",
          id: "sample-full-name",
        },
      ]);
    } finally {
      upgraded.close();
    }
  });

  it("upgrades a populated Phase 4 database without changing existing request data", () => {
    const upgraded = new DatabaseSync(":memory:");
    upgraded.exec("pragma foreign_keys = on");
    try {
      upgraded.exec(migrationScripts.slice(0, 7).join("\n"));
      upgraded
        .prepare(
          `
            insert into leave_requests (
              id, external_request_id, employee_name, employee_email,
              department_code, leave_type_code, leave_category, start_date,
              end_date, reason, status, source, payload_hash, submitted_at
            ) values (
              'existing-request', 'sheet:existing', 'Sample Legacy Employee',
              'legacy.employee@example.test', 'laboratory', 'full_day', 'Sick Leave',
              '2026-08-10', '2026-08-12', 'Existing reason', 'pending',
              'google_forms', ?, '2026-07-22T07:30:00.000Z'
            )
          `,
        )
        .run("e".repeat(64));

      upgraded.exec(migrationScripts.slice(7).join("\n"));

      expect(
        upgraded
          .prepare(
            `
              select employee_name, employee_email, status, approval_mode,
                approval_cycle, version, supervisor_email
              from leave_requests where id = 'existing-request'
            `,
          )
          .get(),
      ).toEqual({
        approval_cycle: 1,
        approval_mode: "supervisor_then_director",
        employee_email: "legacy.employee@example.test",
        employee_name: "Sample Legacy Employee",
        status: "pending",
        supervisor_email: null,
        version: 2,
      });
      expect(upgraded.prepare("pragma foreign_key_check").all()).toEqual([]);
    } finally {
      upgraded.close();
    }
  });

  it("rejects impossible dates and invalid workflow states", () => {
    const baseSql = `
      insert into leave_requests (
        id, external_request_id, employee_name, employee_email, department_code,
        leave_type_code, start_date, end_date, reason, status, source, payload_hash,
        submitted_at
      ) values (?, ?, 'Employee', 'employee@example.com', 'laboratory', 'full_day', ?, ?,
        'Reason', ?, 'google_forms', ?, '2026-07-22T07:30:00.000Z')
    `;
    const insertRequest = database.prepare(baseSql);

    expect(() =>
      insertRequest.run(
        "bad-date",
        "sheet:1",
        "2026-02-30",
        "2026-02-30",
        "pending",
        "a".repeat(64),
      ),
    ).toThrow();
    expect(() =>
      insertRequest.run(
        "bad-state",
        "sheet:2",
        "2026-08-10",
        "2026-08-10",
        "unknown",
        "b".repeat(64),
      ),
    ).toThrow();
  });

  it("creates a 21-day current-year annual leave account for every employee", () => {
    const currentYear = Number(
      database
        .prepare("select strftime('%Y', 'now', '+3 hours') as year")
        .get()!.year,
    );
    const rosterCount = database
      .prepare("select count(*) as count from employees")
      .get() as { count: number };
    const accountSummary = database
      .prepare(
        `
          select count(*) as count, min(entitlement_days) as minimum,
            max(entitlement_days) as maximum
          from annual_leave_accounts
          where leave_year = ?
        `,
      )
      .get(currentYear) as {
      count: number;
      maximum: number;
      minimum: number;
    };

    expect(accountSummary).toEqual({
      count: rosterCount.count,
      maximum: 21,
      minimum: 21,
    });

    database
      .prepare(
        `
          insert into employees (
            id, display_name, email, department_code
          ) values (
            'reception:new_account_test', 'Sample New Account',
            'new.account@example.test', 'reception'
          )
        `,
      )
      .run();
    expect(
      database
        .prepare(
          `
            select entitlement_days, version
            from annual_leave_accounts
            where employee_id = 'reception:new_account_test'
              and leave_year = ?
          `,
        )
        .get(currentYear),
    ).toEqual({ entitlement_days: 21, version: 1 });

    expect(() =>
      database
        .prepare(
          `update annual_leave_accounts
           set entitlement_days = 22
           where employee_id = 'reception:new_account_test'
             and leave_year = ?`,
        )
        .run(currentYear),
    ).toThrow();
  });

  it("backfills stable categories, scheduled request dates, and approved debits", () => {
    const upgraded = new DatabaseSync(":memory:");
    upgraded.exec("pragma foreign_keys = on");
    try {
      upgraded.exec(migrationScripts.slice(0, 16).join("\n"));
      const insert = upgraded.prepare(`
        insert into leave_requests (
          id, external_request_id, employee_id, employee_name, employee_email,
          department_code, leave_type_code, leave_category, start_date,
          end_date, reason, status, source, payload_hash, submitted_at
        ) values (
          @id, @externalId, @employeeId, @employeeName, @employeeEmail,
          @departmentCode, 'full_day', 'Annual Leave', @startDate,
          @endDate, 'Annual leave test', @status, 'google_forms', @hash,
          '2026-07-22T07:30:00.000Z'
        )
      `);
      insert.run({
        departmentCode: "nursing",
        employeeEmail: "assistant.alpha@example.test",
        employeeId: "nursing:sample_alpha",
        employeeName: "Sample Dental Assistant Alpha",
        endDate: "2027-01-02",
        externalId: "annual:cross-year",
        hash: "a".repeat(64),
        id: "annual-cross-year",
        startDate: "2026-12-30",
        status: "approved",
      });
      insert.run({
        departmentCode: "doctors",
        employeeEmail: "doctor.echo@example.test",
        employeeId: "doctor:sample_echo",
        employeeName: "Dr. Sample Echo",
        endDate: "2026-07-11",
        externalId: "annual:doctor",
        hash: "b".repeat(64),
        id: "annual-doctor",
        startDate: "2026-06-28",
        status: "approved",
      });
      insert.run({
        departmentCode: "reception",
        employeeEmail: "reception.alpha@example.test",
        employeeId: "reception:sample_alpha",
        employeeName: "Sample Reception Alpha",
        endDate: "2026-08-02",
        externalId: "annual:pending",
        hash: "c".repeat(64),
        id: "annual-pending",
        startDate: "2026-08-01",
        status: "pending",
      });

      upgraded.exec(migrationScripts.slice(16).join("\n"));

      expect(
        upgraded
          .prepare(
            `
              select id, leave_category_code
              from leave_requests
              where id like 'annual-%'
              order by id
            `,
          )
          .all(),
      ).toEqual([
        { id: "annual-cross-year", leave_category_code: "annual_leave" },
        { id: "annual-doctor", leave_category_code: "annual_leave" },
        { id: "annual-pending", leave_category_code: "annual_leave" },
      ]);
      expect(
        upgraded
          .prepare(
            `
              select leave_date, leave_year, counting_method
              from annual_leave_request_dates
              where leave_request_id = 'annual-cross-year'
              order by leave_date
            `,
          )
          .all(),
      ).toEqual([
        {
          counting_method: "clinic_workweek",
          leave_date: "2026-12-30",
          leave_year: 2026,
        },
        {
          counting_method: "clinic_workweek",
          leave_date: "2026-12-31",
          leave_year: 2026,
        },
        {
          counting_method: "clinic_workweek",
          leave_date: "2027-01-02",
          leave_year: 2027,
        },
      ]);
      expect(
        upgraded
          .prepare(
            `
              select leave_date
              from annual_leave_request_dates
              where leave_request_id = 'annual-doctor'
              order by leave_date
            `,
          )
          .all(),
      ).toEqual([{ leave_date: "2026-06-30" }, { leave_date: "2026-07-02" }]);
      expect(
        upgraded
          .prepare(
            `
              select leave_request_id, leave_year, days_delta
              from annual_leave_ledger
              where leave_request_id like 'annual-%'
              order by leave_request_id, leave_year
            `,
          )
          .all(),
      ).toEqual([
        {
          days_delta: -2,
          leave_request_id: "annual-cross-year",
          leave_year: 2026,
        },
        {
          days_delta: -1,
          leave_request_id: "annual-cross-year",
          leave_year: 2027,
        },
        {
          days_delta: -2,
          leave_request_id: "annual-doctor",
          leave_year: 2026,
        },
      ]);
      expect(
        upgraded
          .prepare(
            `
              select count(*) as count
              from annual_leave_request_dates
              where leave_request_id = 'annual-pending'
            `,
          )
          .get(),
      ).toEqual({ count: 2 });
      expect(
        upgraded
          .prepare(
            `
              select count(*) as count
              from annual_leave_ledger
              where leave_request_id = 'annual-pending'
            `,
          )
          .get(),
      ).toEqual({ count: 0 });
      expect(upgraded.prepare("pragma foreign_key_check").all()).toEqual([]);
    } finally {
      upgraded.close();
    }
  });

  it("enforces annual leave ledger shapes, uniqueness, and immutability", () => {
    database
      .prepare(
        `
          insert into leave_requests (
            id, external_request_id, employee_id, employee_name,
            employee_email, department_code, leave_type_code, leave_category,
            leave_category_code, start_date, end_date, reason, status, source,
            payload_hash, submitted_at
          ) values (
            'annual-ledger-request', 'annual:ledger',
            'nursing:sample_alpha', 'Sample Dental Assistant Alpha',
            'assistant.alpha@example.test', 'nursing', 'full_day',
            'Annual Leave', 'annual_leave', '2026-08-01', '2026-08-02',
            'Annual leave test', 'approved', 'google_forms', ?,
            '2026-07-22T07:30:00.000Z'
          )
        `,
      )
      .run("d".repeat(64));
    database
      .prepare(
        `
          insert or ignore into annual_leave_accounts (
            employee_id, leave_year
          ) values ('nursing:sample_alpha', 2026)
        `,
      )
      .run();
    expect(() =>
      database
        .prepare(
          `
            insert into annual_leave_request_dates (
              leave_request_id, approval_cycle, leave_date, leave_year,
              employee_id, counting_method
            ) values (
              'annual-ledger-request', 1, '2026-08-02', 2026,
              'nursing:sample_bravo', 'clinic_workweek'
            )
          `,
        )
        .run(),
    ).toThrow("invalid annual leave request date snapshot");
    expect(() =>
      database
        .prepare(
          `
            insert into annual_leave_ledger (
              id, employee_id, leave_year, entry_type, days_delta,
              leave_request_id, approval_cycle
            ) values (
              'annual-bad-debit', 'nursing:sample_alpha', 2026,
              'request_debit', -2, 'annual-ledger-request', 1
            )
          `,
        )
        .run(),
    ).toThrow("annual leave debit does not match its request snapshot");
    database
      .prepare(
        `
          insert into annual_leave_request_dates (
            leave_request_id, approval_cycle, leave_date, leave_year,
            employee_id, counting_method
          ) values (
            'annual-ledger-request', 1, '2026-08-01', 2026,
            'nursing:sample_alpha', 'clinic_workweek'
          )
        `,
      )
      .run();

    expect(() =>
      database
        .prepare(
          `
            insert into annual_leave_ledger (
              id, employee_id, leave_year, entry_type, days_delta,
              leave_request_id, approval_cycle, reversal_of_entry_id
            ) values (
              'annual-bad-credit', 'nursing:sample_alpha', 2026,
              'request_credit', 2, 'annual-ledger-request', 1,
              'annual-debit'
            )
          `,
        )
        .run(),
    ).toThrow("annual leave credit does not exactly reverse its debit");
    database
      .prepare(
        `
          insert into annual_leave_ledger (
            id, employee_id, leave_year, entry_type, days_delta,
            leave_request_id, approval_cycle
          ) values (
            'annual-debit', 'nursing:sample_alpha', 2026,
            'request_debit', -1, 'annual-ledger-request', 1
          )
        `,
      )
      .run();

    expect(() =>
      database
        .prepare(
          `
            insert into annual_leave_ledger (
              id, employee_id, leave_year, entry_type, days_delta,
              leave_request_id, approval_cycle
            ) values (
              'annual-duplicate', 'nursing:sample_alpha', 2026,
              'request_debit', -1, 'annual-ledger-request', 1
            )
          `,
        )
        .run(),
    ).toThrow();
    expect(() =>
      database
        .prepare(
          `
            insert into annual_leave_ledger (
              id, employee_id, leave_year, entry_type, days_delta
            ) values (
              'bad-adjustment', 'nursing:sample_alpha', 2026,
              'manual_adjustment', 1
            )
          `,
        )
        .run(),
    ).toThrow();
    expect(() =>
      database
        .prepare(
          "update annual_leave_ledger set days_delta = -2 where id = 'annual-debit'",
        )
        .run(),
    ).toThrow("annual leave ledger is immutable");
    expect(() =>
      database
        .prepare(
          `
            update annual_leave_request_dates
            set leave_date = '2026-08-02'
            where leave_request_id = 'annual-ledger-request'
          `,
        )
        .run(),
    ).toThrow("annual leave request dates are immutable");
    expect(() =>
      database
        .prepare(
          `
            update leave_requests
            set leave_category_code = 'not_a_category'
            where id = 'annual-ledger-request'
          `,
        )
        .run(),
    ).toThrow("foreign key constraint failed: leave_category_code");
  });
});
