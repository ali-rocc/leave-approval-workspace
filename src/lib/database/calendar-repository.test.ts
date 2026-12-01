import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  getCalendarEvents,
  getCalendarSettings,
  updateCalendarSettings,
} from "./calendar-repository";

const migrationsDirectory = path.resolve(process.cwd(), "database/migrations");
const migrationSql = fs
  .readdirSync(migrationsDirectory)
  .filter((fileName) => fileName.endsWith(".sql"))
  .sort()
  .map((fileName) =>
    fs.readFileSync(path.join(migrationsDirectory, fileName), "utf8"),
  )
  .join("\n");

let database: DatabaseSync;

beforeEach(() => {
  database = new DatabaseSync(":memory:");
  database.exec("pragma foreign_keys = on");
  database.exec(migrationSql);
  database
    .prepare(
      `
        insert into leave_requests (
          id, external_request_id, employee_name, employee_email,
          department_code, leave_type_code, leave_category,
          leave_category_code, start_date, end_date, start_time, end_time,
          reason, notes, status, source,
          payload_hash, submitted_at
        ) values (
          'request-1', 'sheet:1', 'Sample Laboratory Alpha',
          'laboratory.alpha@example.test', 'laboratory',
          'full_day', 'Sick Leave', 'sick_leave', '2026-07-23', '2026-07-31', null, null,
          'Private reason', '', 'pending', 'google_forms', ?,
          '2026-07-22T15:05:51.000Z'
        )
      `,
    )
    .run("a".repeat(64));
});

afterEach(() => database.close());

describe("calendar repository", () => {
  it("returns color-coded calendar data without private intake fields", () => {
    const events = getCalendarEvents(database, "2026-07-01", "2026-08-01");

    expect(events).toEqual([
      expect.objectContaining({
        categoryCode: "sick_leave",
        categoryColor: "#e11d48",
        departmentColor: "#0891b2",
        departmentName: "Laboratory",
        employeeName: "Sample Laboratory Alpha",
        status: "pending",
      }),
    ]);
    expect(JSON.stringify(events)).not.toContain("Private reason");
    expect(JSON.stringify(events)).not.toContain(
      "laboratory.alpha@example.test",
    );
  });

  it("projects a timed excuse with its category, kind, and duration only", () => {
    database
      .prepare(
        `
          insert into leave_requests (
            id, external_request_id, employee_id, employee_name,
            employee_email, department_code, leave_type_code, leave_category,
            leave_category_code, start_date, end_date, start_time, end_time,
            reason, notes, status,
            source, payload_hash, submitted_at, request_kind,
            replacement_availability, replacement_details
          ) values (
            'excuse-calendar', 'excuse:calendar', 'nursing:sample_alpha',
            'Typed Name', 'assistant.alpha@example.test', 'nursing',
            'excuse_60_minutes', 'Excuse', 'excuse', '2026-07-25', '2026-07-25',
            '09:00', '10:00', 'Private excuse reason', '', 'pending',
            'google_forms_excuse', ?, '2026-07-22T15:05:51.000Z', 'excuse',
            'other', 'Private replacement details'
          )
        `,
      )
      .run("b".repeat(64));

    const event = getCalendarEvents(database, "2026-07-25", "2026-07-25").find(
      ({ id }) => id === "excuse-calendar",
    );
    expect(event).toMatchObject({
      categoryCode: "excuse",
      durationMinutes: 60,
      employeeName: "Sample Dental Assistant Alpha",
      requestKind: "excuse",
      startTime: "09:00",
      endTime: "10:00",
    });
    expect(JSON.stringify(event)).not.toContain("Private excuse reason");
    expect(JSON.stringify(event)).not.toContain("Private replacement details");
  });

  it("keeps pending and approved requests on the calendar but excludes closed requests", () => {
    const insertRequest = database.prepare(
      `
        insert into leave_requests (
          id, external_request_id, employee_name, employee_email,
          department_code, leave_type_code, leave_category, start_date,
          end_date, reason, notes, status, source, payload_hash, submitted_at
        ) values (?, ?, ?, ?, 'laboratory', 'full_day', 'Annual Leave',
          '2026-07-24', '2026-07-24', 'Private reason', '', ?,
          'google_forms', ?, '2026-07-22T16:00:00.000Z')
      `,
    );
    insertRequest.run(
      "request-approved",
      "sheet:approved",
      "Sample Approved Employee",
      "approved@example.com",
      "approved",
      "b".repeat(64),
    );
    insertRequest.run(
      "request-rejected",
      "sheet:rejected",
      "Sample Rejected Employee",
      "rejected@example.com",
      "rejected",
      "c".repeat(64),
    );
    insertRequest.run(
      "request-cancelled",
      "sheet:cancelled",
      "Sample Cancelled Employee",
      "cancelled@example.com",
      "cancelled",
      "d".repeat(64),
    );

    const eventIds = getCalendarEvents(
      database,
      "2026-07-01",
      "2026-08-01",
    ).map(({ id }) => id);

    expect(eventIds).toEqual(
      expect.arrayContaining(["request-1", "request-approved"]),
    );
    expect(eventIds).not.toContain("request-rejected");
    expect(eventIds).not.toContain("request-cancelled");
  });

  it("shows supervisor and HR checks separately from final director approval", () => {
    database
      .prepare(
        `
          insert into users (
            id, email, display_name, role, password_hash, password_salt,
            must_change_password, is_active
          ) values
            (
              'calendar-manager', 'manager.alpha@example.test', 'Sample Supervisor Alpha',
              'manager', 'hash', 'salt', 0, 1
            ),
            (
              'calendar-hr', 'hr.alpha@example.test', 'Sample HR Alpha',
              'hr_manager', 'hash', 'salt', 0, 1
            )
        `,
      )
      .run();
    database
      .prepare(
        `
          update leave_requests
          set approval_mode = 'supervisor_then_director',
            assigned_manager_user_id = 'calendar-manager'
          where id = 'request-1'
        `,
      )
      .run();
    database
      .prepare(
        `
          insert into approval_actions (
            leave_request_id, approval_cycle, stage, action, actor_user_id,
            coverage_confirmed
          ) values (
            'request-1', 1, 'supervisor_review', 'approve', 'calendar-manager', 1
          )
        `,
      )
      .run();

    expect(
      getCalendarEvents(database, "2026-07-01", "2026-08-01").find(
        ({ id }) => id === "request-1",
      ),
    ).toMatchObject({
      decisionState: "supervisor_approved",
      status: "pending",
    });

    database
      .prepare(
        `
          insert into approval_actions (
            leave_request_id, approval_cycle, stage, action, actor_user_id,
            balance_verified
          ) values (
            'request-1', 1, 'hr_review', 'approve', 'calendar-hr', 1
          )
        `,
      )
      .run();

    expect(
      getCalendarEvents(database, "2026-07-01", "2026-08-01").find(
        ({ id }) => id === "request-1",
      ),
    ).toMatchObject({
      decisionState: "hr_approved",
      status: "pending",
    });

    database
      .prepare("update leave_requests set status = 'approved' where id = ?")
      .run("request-1");

    expect(
      getCalendarEvents(database, "2026-07-01", "2026-08-01").find(
        ({ id }) => id === "request-1",
      ),
    ).toMatchObject({
      decisionState: "director_approved",
      status: "approved",
    });
  });

  it("persists director-editable preferences and limits", () => {
    const current = getCalendarSettings(database);
    const updated = updateCalendarSettings(database, {
      general: {
        ...current.general,
        clinicName: "Dental Operations",
        compactEvents: true,
      },
      categories: current.categories.map((category) =>
        category.code === "sick_leave"
          ? { ...category, color: "#be123c", maxAwayPerDay: 4 }
          : category,
      ),
      departmentLimits: current.departmentLimits.map((limit) =>
        limit.departmentCode === "laboratory"
          ? { ...limit, color: "#0e7490", maxAwayPerDay: 2 }
          : limit,
      ),
      doctorSchedules: current.doctorSchedules,
    });

    expect(updated.general).toMatchObject({
      clinicName: "Dental Operations",
      compactEvents: true,
    });
    expect(
      updated.categories.find((category) => category.code === "sick_leave"),
    ).toMatchObject({ color: "#be123c", maxAwayPerDay: 4 });
    expect(
      updated.departmentLimits.find(
        (limit) => limit.departmentCode === "laboratory",
      ),
    ).toMatchObject({
      color: "#0e7490",
      maxAwayPerDay: 2,
      staffCount: 2,
    });
  });

  it("matches a form-name variant and projects doctor leave onto rostered days", () => {
    database
      .prepare(
        `
          insert into leave_requests (
            id, external_request_id, employee_name, employee_email,
            department_code, leave_type_code, leave_category, start_date,
            end_date, reason, notes, status, source, payload_hash, submitted_at
          ) values (
            'doctor-request', 'sheet:doctor', 'Doctor Alpha',
            'doctor.alpha.request@example.test', 'doctors', 'full_day', 'Annual Leave',
            '2026-07-20', '2026-07-24', 'Reason', '', 'pending',
            'google_forms', ?, '2026-07-19T08:00:00.000Z'
          )
        `,
      )
      .run("b".repeat(64));

    const event = getCalendarEvents(database, "2026-07-19", "2026-07-25").find(
      (item) => item.id === "doctor-request",
    );

    expect(event).toMatchObject({
      scheduleDoctorName: "Dr. Sample Alpha",
      scheduleSpecialty: "General Dentistry",
      scheduleStatus: "linked",
    });
    expect(event?.scheduledShifts).toEqual([
      expect.objectContaining({ date: "2026-07-20", clinics: "Room 1" }),
      expect.objectContaining({ date: "2026-07-22", clinics: "Room 1" }),
    ]);
  });

  it("keeps current-cycle annual leave dates stable after a doctor schedule changes", () => {
    database
      .prepare(
        `
          insert into leave_requests (
            id, external_request_id, employee_id, employee_name,
            employee_email, department_code, leave_type_code, leave_category,
            leave_category_code, start_date, end_date, reason, notes, status,
            source, payload_hash, submitted_at
          ) values (
            'annual-doctor-request', 'sheet:annual-doctor',
            'doctor:sample_alpha', 'Doctor Alpha',
            'doctor.alpha@example.test', 'doctors', 'full_day', 'Annual Leave',
            'annual_leave', '2026-07-20', '2026-07-24', 'Reason', '', 'pending',
            'google_forms', ?, '2026-07-19T08:00:00.000Z'
          )
        `,
      )
      .run("f".repeat(64));
    const insertSnapshot = database.prepare(
      `
        insert into annual_leave_request_dates (
          leave_request_id, approval_cycle, leave_date, leave_year,
          employee_id, counting_method
        ) values (
          'annual-doctor-request', ?, ?, 2026,
          'doctor:sample_alpha', 'doctor_schedule'
        )
      `,
    );
    insertSnapshot.run(1, "2026-07-20");
    database
      .prepare(
        `
          update leave_requests set approval_cycle = 2
          where id = 'annual-doctor-request'
        `,
      )
      .run();
    insertSnapshot.run(2, "2026-07-22");

    database
      .prepare("delete from doctor_schedule_entries where doctor_code = ?")
      .run("sample_alpha");
    database
      .prepare(
        `
          insert into doctor_schedule_entries (
            doctor_code, weekday, clinics, time_label, recurrence
          ) values ('sample_alpha', 2, 'Room 9', '09:00-17:00', 'weekly')
        `,
      )
      .run();

    const event = getCalendarEvents(database, "2026-07-20", "2026-07-24").find(
      ({ id }) => id === "annual-doctor-request",
    );

    expect(event?.annualLeaveDates).toEqual(["2026-07-22"]);
    expect(event?.scheduledShifts.map(({ date }) => date)).toEqual([
      "2026-07-21",
    ]);
  });

  it("links a confirmed alias and never projects doctor leave onto Friday", () => {
    database
      .prepare(
        `
          insert into leave_requests (
            id, external_request_id, employee_name, employee_email,
            department_code, leave_type_code, leave_category, start_date,
            end_date, reason, notes, status, source, payload_hash, submitted_at
          ) values (
            'sample-request', 'sheet:sample-alpha', 'Doctor Alpha',
            'doctor.alpha.request@example.test',
            'doctors', 'full_day', 'Annual Leave', '2026-08-01',
            '2026-08-08', 'Reason', '', 'approved', 'google_forms', ?,
            '2026-07-23T08:00:00.000Z'
          )
        `,
      )
      .run("d".repeat(64));

    const event = getCalendarEvents(database, "2026-08-01", "2026-08-08").find(
      (item) => item.id === "sample-request",
    );

    expect(event).toMatchObject({
      employeeName: "Dr. Sample Alpha",
      scheduleDoctorCode: "sample_alpha",
      scheduleDoctorName: "Dr. Sample Alpha",
      scheduleStatus: "linked",
    });
    expect(event?.scheduledShifts.map(({ date }) => date)).toEqual([
      "2026-08-01",
      "2026-08-03",
      "2026-08-05",
      "2026-08-08",
    ]);
    expect(
      event?.scheduledShifts.some(
        ({ date }) => new Date(`${date}T00:00:00Z`).getUTCDay() === 5,
      ),
    ).toBe(false);
  });

  it("matches submitted-name variants for every placeholder doctor", () => {
    const doctorCodes = [
      "sample_alpha",
      "sample_bravo",
      "sample_charlie",
      "sample_delta",
      "sample_echo",
      "sample_foxtrot",
      "sample_golf",
      "sample_hotel",
    ] as const;
    const phoneticNames = [
      "Alpha",
      "Bravo",
      "Charlie",
      "Delta",
      "Echo",
      "Foxtrot",
      "Golf",
      "Hotel",
    ] as const;
    const variants = doctorCodes.map(
      (doctorCode, index) =>
        [doctorCode, `Doctor ${phoneticNames[index]}`] as const,
    );
    const insertRequest = database.prepare(
      `
        insert into leave_requests (
          id, external_request_id, employee_name, employee_email,
          department_code, leave_type_code, leave_category, start_date,
          end_date, reason, notes, status, source, payload_hash, submitted_at
        ) values (?, ?, ?, ?, 'doctors', 'full_day', 'Annual Leave',
          '2026-08-01', '2026-08-08', 'Reason', '', 'pending',
          'google_forms', ?, '2026-07-23T08:00:00.000Z')
      `,
    );

    variants.forEach(([, submittedName], index) => {
      insertRequest.run(
        `variant-${index}`,
        `sheet:variant-${index}`,
        submittedName,
        `doctor-${index}@example.test`,
        index.toString(16).padStart(64, "0"),
      );
    });

    const events = getCalendarEvents(database, "2026-08-01", "2026-08-08");
    variants.forEach(([doctorCode], index) => {
      const event = events.find(({ id }) => id === `variant-${index}`);
      expect(event, doctorCode).toMatchObject({
        scheduleDoctorCode: doctorCode,
        scheduleStatus: "linked",
      });
      expect(
        event?.scheduledShifts.some(
          ({ date }) => new Date(`${date}T00:00:00Z`).getUTCDay() === 5,
        ),
        doctorCode,
      ).toBe(false);
    });
  });

  it("leaves incomplete or ambiguous doctor names unmatched", () => {
    database
      .prepare(
        `
          insert into leave_requests (
            id, external_request_id, employee_name, employee_email,
            department_code, leave_type_code, leave_category, start_date,
            end_date, reason, notes, status, source, payload_hash, submitted_at
          ) values (
            'ambiguous-doctor', 'sheet:ambiguous-doctor', 'Dr Sample',
            'ambiguous@example.test', 'doctors', 'full_day', 'Annual Leave',
            '2026-08-01', '2026-08-08', 'Reason', '', 'pending',
            'google_forms', ?, '2026-07-23T08:00:00.000Z'
          )
        `,
      )
      .run("e".repeat(64));

    const event = getCalendarEvents(database, "2026-08-01", "2026-08-08").find(
      ({ id }) => id === "ambiguous-doctor",
    );

    expect(event).toMatchObject({
      employeeName: "Dr Sample",
      scheduleDoctorCode: null,
      scheduleStatus: "unmatched",
    });
    expect(event?.scheduledShifts).toEqual([]);
  });

  it("uses the editable anchor for alternating attendance weeks", () => {
    database
      .prepare(
        `
          insert into leave_requests (
            id, external_request_id, employee_name, employee_email,
            department_code, leave_type_code, start_date, end_date, reason,
            notes, status, source, payload_hash, submitted_at
          ) values (
            'alternating-request', 'sheet:alternating', 'Dr. Sample Echo',
            'doctor.echo@example.test', 'doctors', 'full_day', '2026-07-05',
            '2026-07-14', 'Reason', '', 'pending', 'google_forms', ?,
            '2026-07-04T08:00:00.000Z'
          )
        `,
      )
      .run("c".repeat(64));

    const event = getCalendarEvents(database, "2026-07-05", "2026-07-14").find(
      (item) => item.id === "alternating-request",
    );

    expect(event?.scheduledShifts.map((shift) => shift.date)).toEqual([
      "2026-07-14",
    ]);
  });
});
