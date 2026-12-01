import { createHmac } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { handleLeaveRequestIngestion } from "@/lib/integrations/leave-request-handler";

const secret = "test-secret-with-at-least-thirty-two-characters";
const timestamp = "2026-07-22T15:05:51.000Z";
const migrationsDirectory = path.resolve(process.cwd(), "database/migrations");
const migrationSql = fs
  .readdirSync(migrationsDirectory)
  .filter((fileName) => fileName.endsWith(".sql"))
  .sort()
  .map((fileName) =>
    fs.readFileSync(path.join(migrationsDirectory, fileName), "utf8"),
  )
  .join("\n");

const validPayload = {
  externalRequestId: "google-forms:test-request-1",
  employeeName: "Sample Laboratory Alpha",
  employeeEmail: "laboratory.alpha@example.test",
  supervisorEmail: "manager.alpha@example.test",
  departmentCode: "laboratory",
  leaveType: "full_day",
  leaveCategory: "Sick Leave",
  startDate: "2026-07-23",
  endDate: "2026-07-31",
  startTime: null,
  endTime: null,
  reason: "Hospital treatment",
  notes: "Job title: Dental Lab",
  documentUrl: "https://drive.google.com/open?id=example",
  source: "google_forms",
  submittedAt: "2026-07-22T15:05:51.000Z",
};

let database: DatabaseSync;

beforeEach(() => {
  database = new DatabaseSync(":memory:");
  database.exec("pragma foreign_keys = on");
  database.exec(migrationSql);
});

afterEach(() => {
  database.close();
});

function signedRequest(payload: unknown): Request {
  const body = JSON.stringify(payload);
  const signature = `sha256=${createHmac("sha256", secret)
    .update(`${timestamp}.${body}`, "utf8")
    .digest("hex")}`;

  return new Request("http://localhost/api/v1/leave-requests", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Leave-Signature": signature,
      "X-Leave-Timestamp": timestamp,
    },
    body,
  });
}

async function send(payload: unknown): Promise<Response> {
  return handleLeaveRequestIngestion(signedRequest(payload), {
    database,
    now: Date.parse(timestamp),
    secret,
  });
}

describe("leave request ingestion handler", () => {
  it.each([
    ["Sick Leave", "sick_leave"],
    ["Emergency Leave", "emergency_leave"],
    ["Scientific Leave", "scientific_leave"],
    ["Maternity Leave", "maternity_leave"],
    ["Unpaid Leave", "unpaid_leave"],
    ["Bereavement Leave", "bereavement_leave"],
    ["Marriage Leave", "marriage_leave"],
  ])("resolves %s to %s", async (leaveCategory, leaveCategoryCode) => {
    const response = await send({
      ...validPayload,
      externalRequestId: `google-forms:category-${leaveCategoryCode}`,
      leaveCategory,
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      data: { request: { leaveCategoryCode } },
    });
  });

  it("rejects an unknown category instead of silently storing Other", async () => {
    const response = await send({
      ...validPayload,
      externalRequestId: "google-forms:unknown-category",
      leaveCategory: "Completely Invalid Category",
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      error: { code: "UNKNOWN_LEAVE_CATEGORY" },
    });
    expect(
      database.prepare("select count(*) as count from leave_requests").get(),
    ).toEqual({ count: 0 });
  });
  it("uses the department manager when a submitted supervisor is missing or inactive", async () => {
    database
      .prepare(
        `insert into users (
          id, email, display_name, role, password_hash, password_salt,
          must_change_password, is_active
        ) values ('manager-routing', 'routing.manager@example.test',
          'Routing Manager', 'manager', 'hash', 'salt', 0, 1)`,
      )
      .run();
    database
      .prepare(
        `update department_manager_assignments
         set manager_user_id = 'manager-routing', version = version + 1
         where department_code = 'laboratory'`,
      )
      .run();

    const response = await send({
      ...validPayload,
      externalRequestId: "google-forms:department-manager-fallback",
      supervisorEmail: "inactive.manager@example.test",
    });

    expect(response.status).toBe(201);
    expect(
      database
        .prepare(
          `select assigned_manager_user_id from leave_requests
           where external_request_id = ?`,
        )
        .get("google-forms:department-manager-fallback"),
    ).toEqual({ assigned_manager_user_id: "manager-routing" });
  });

  it("stores a valid request and returns an exact retry", async () => {
    const created = await send(validPayload);
    const createdBody = (await created.json()) as {
      data: { idempotentReplay: boolean; request: { status: string } };
    };

    expect(created.status).toBe(201);
    expect(createdBody.data).toMatchObject({
      idempotentReplay: false,
      request: { status: "pending" },
    });
    expect(
      database
        .prepare(
          "select count(*) as count, supervisor_email, approval_mode, approval_cycle, version from leave_requests",
        )
        .get(),
    ).toEqual({
      approval_cycle: 1,
      approval_mode: "supervisor_then_director",
      count: 1,
      supervisor_email: "manager.alpha@example.test",
      version: 1,
    });

    const replay = await send(validPayload);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({
      data: { idempotentReplay: true },
    });
  });

  it("accepts a missing supervisor and keeps the fixed workflow on retries and new intake", async () => {
    const withoutSupervisor = {
      ...validPayload,
      externalRequestId: "google-forms:missing-supervisor",
    } as Partial<typeof validPayload>;
    delete withoutSupervisor.supervisorEmail;

    const first = await send(withoutSupervisor);
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({
      data: {
        idempotentReplay: false,
        request: {
          approvalMode: "supervisor_then_director",
          supervisorEmail: null,
        },
      },
    });
    expect(
      database
        .prepare(
          "select approval_mode, assigned_manager_user_id, supervisor_email from leave_requests where external_request_id = ?",
        )
        .get("google-forms:missing-supervisor"),
    ).toEqual({
      approval_mode: "supervisor_then_director",
      assigned_manager_user_id: null,
      supervisor_email: null,
    });

    const replay = await send(withoutSupervisor);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({
      data: {
        idempotentReplay: true,
        request: { approvalMode: "supervisor_then_director" },
      },
    });

    const second = await send({
      ...withoutSupervisor,
      externalRequestId: "google-forms:missing-supervisor-second",
    });
    expect(second.status).toBe(201);
    expect(await second.json()).toMatchObject({
      data: { request: { approvalMode: "supervisor_then_director" } },
    });
  });

  it("links a submitted doctor-name variant to the stable database roster", async () => {
    const response = await send({
      ...validPayload,
      departmentCode: "doctors",
      employeeEmail: "doctor.alpha.request@example.test",
      employeeName: "Doctor Alpha",
      externalRequestId: "google-forms:sample-doctor-alpha",
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      data: {
        request: {
          departmentCode: "doctors",
          employeeId: "doctor:sample_alpha",
        },
      },
    });
    expect(
      database
        .prepare(
          "select employee_id from leave_requests where external_request_id = 'google-forms:sample-doctor-alpha'",
        )
        .get(),
    ).toEqual({ employee_id: "doctor:sample_alpha" });
  });

  it("classifies annual leave canonically and snapshots working dates once", async () => {
    const annualPayload = {
      ...validPayload,
      endDate: "2026-08-10",
      externalRequestId: "google-forms:annual-snapshot",
      leaveCategory: "annual leave",
      startDate: "2026-08-07",
    };

    const created = await send(annualPayload);
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({
      data: {
        request: {
          employeeId: "laboratory:sample_alpha",
          leaveCategoryCode: "annual_leave",
        },
      },
    });
    expect(
      database
        .prepare(
          `select leave_date from annual_leave_request_dates
           where leave_request_id = (
             select id from leave_requests where external_request_id = ?
           ) order by leave_date`,
        )
        .all(annualPayload.externalRequestId),
    ).toEqual([
      { leave_date: "2026-08-08" },
      { leave_date: "2026-08-09" },
      { leave_date: "2026-08-10" },
    ]);

    expect((await send(annualPayload)).status).toBe(200);
    expect(
      database
        .prepare(
          `select count(*) as count from annual_leave_request_dates
           where leave_request_id = (
             select id from leave_requests where external_request_id = ?
           )`,
        )
        .get(annualPayload.externalRequestId),
    ).toEqual({ count: 3 });
  });

  it("requires a roster link, full-day type, and doctor schedule for annual leave", async () => {
    const unknownEmployee = await send({
      ...validPayload,
      employeeEmail: "unknown.employee@example.test",
      employeeName: "Unknown Employee",
      externalRequestId: "google-forms:annual-unknown",
      leaveCategory: "Annual Leave",
    });
    expect(unknownEmployee.status).toBe(422);
    expect(await unknownEmployee.json()).toMatchObject({
      error: { code: "UNKNOWN_EMPLOYEE" },
    });

    const timedAnnual = await send({
      ...validPayload,
      endDate: "2026-08-10",
      endTime: "10:00",
      externalRequestId: "google-forms:annual-timed",
      leaveCategory: "Annual Leave",
      leaveType: "one_hour_start_of_shift",
      startDate: "2026-08-10",
      startTime: "09:00",
    });
    expect(timedAnnual.status).toBe(422);
    expect(await timedAnnual.json()).toMatchObject({
      error: { code: "ANNUAL_LEAVE_REQUIRES_FULL_DAY" },
    });

    database
      .prepare(
        "delete from doctor_schedule_entries where doctor_code = 'sample_alpha'",
      )
      .run();
    const missingSchedule = await send({
      ...validPayload,
      departmentCode: "doctors",
      employeeEmail: "doctor.alpha.request@example.test",
      employeeName: "Doctor Alpha",
      endDate: "2026-08-10",
      externalRequestId: "google-forms:annual-missing-schedule",
      leaveCategory: "Annual Leave",
      startDate: "2026-08-08",
    });
    expect(missingSchedule.status).toBe(422);
    expect(await missingSchedule.json()).toMatchObject({
      error: { code: "ANNUAL_LEAVE_SCHEDULE_REQUIRED" },
    });
  });

  it("rejects an external ID reused for different content", async () => {
    expect((await send(validPayload)).status).toBe(201);

    const conflict = await send({
      ...validPayload,
      reason: "Different reason",
    });

    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({
      error: { code: "IDEMPOTENCY_CONFLICT" },
    });
  });

  it("rejects unauthenticated and invalid reference values", async () => {
    const databaseProvider = vi.fn(async () => {
      throw new Error("An unauthenticated request must not reach Postgres");
    });
    const unsigned = await handleLeaveRequestIngestion(
      new Request("http://localhost/api/v1/leave-requests", {
        method: "POST",
        body: JSON.stringify(validPayload),
      }),
      { databaseProvider, now: Date.parse(timestamp), secret },
    );
    expect(unsigned.status).toBe(401);
    expect(databaseProvider).not.toHaveBeenCalled();

    const unknownDepartment = await send({
      ...validPayload,
      departmentCode: "unknown",
    });
    expect(unknownDepartment.status).toBe(422);
    expect(await unknownDepartment.json()).toMatchObject({
      error: { code: "UNKNOWN_DEPARTMENT" },
    });
  });
});
