import { createHmac } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { handleExcuseRequestIngestion } from "@/lib/integrations/excuse-request-handler";

const secret = "test-secret-with-at-least-thirty-two-characters";
const timestamp = "2026-07-25T15:05:51.000Z";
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
  documentUrl: "https://drive.google.com/file/d/sample/view",
  employeeEmail: "assistant.alpha@example.test",
  employeeName: "Assistant Alpha typed differently",
  endDate: "2026-08-03",
  endTime: "09:30",
  externalRequestId: "google-forms-excuse:test-1",
  leaveCategory: "Excuse",
  leaveType: "excuse_30_minutes",
  notes: "",
  reason: "Medical appointment",
  replacementAvailability: "yes",
  requestKind: "excuse",
  source: "google_forms_excuse",
  startDate: "2026-08-03",
  startTime: "09:00",
  submittedAt: timestamp,
};

let database: DatabaseSync;

beforeEach(() => {
  database = new DatabaseSync(":memory:");
  database.exec("pragma foreign_keys = on");
  database.exec(migrationSql);
});

afterEach(() => database.close());

function signedRequest(payload: unknown): Request {
  const body = JSON.stringify(payload);
  const signature = `sha256=${createHmac("sha256", secret)
    .update(`${timestamp}.${body}`, "utf8")
    .digest("hex")}`;
  return new Request("http://localhost/api/v1/excuse-requests", {
    body,
    headers: {
      "Content-Type": "application/json",
      "X-Leave-Signature": signature,
      "X-Leave-Timestamp": timestamp,
    },
    method: "POST",
  });
}

async function send(payload: unknown): Promise<Response> {
  return handleExcuseRequestIngestion(signedRequest(payload), {
    database,
    now: Date.parse(timestamp),
    secret,
  });
}

describe("excuse request ingestion handler", () => {
  it("routes a form without a supervisor field to the roster department manager", async () => {
    database
      .prepare(
        `insert into users (
          id, email, display_name, role, password_hash, password_salt,
          must_change_password, is_active
        ) values ('nursing-manager', 'nursing.manager@example.test',
          'Nursing Manager', 'manager', 'hash', 'salt', 0, 1)`,
      )
      .run();
    database
      .prepare(
        `update department_manager_assignments
         set manager_user_id = 'nursing-manager', version = version + 1
         where department_code = 'nursing'`,
      )
      .run();

    const created = await send({
      ...validPayload,
      externalRequestId: "google-forms-excuse:department-routing",
    });

    expect(created.status).toBe(201);
    expect(
      database
        .prepare(
          `select assigned_manager_user_id, supervisor_email
           from leave_requests where external_request_id = ?`,
        )
        .get("google-forms-excuse:department-routing"),
    ).toEqual({
      assigned_manager_user_id: "nursing-manager",
      supervisor_email: null,
    });
  });

  it("derives the live roster identity and stores an idempotent excuse", async () => {
    const created = await send(validPayload);
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({
      data: {
        idempotentReplay: false,
        request: {
          departmentCode: "nursing",
          employeeId: "nursing:sample_alpha",
          replacementAvailability: "yes",
          requestKind: "excuse",
        },
      },
    });
    expect(
      database
        .prepare(
          `select request_kind, replacement_availability, replacement_details, document_url
           from leave_requests where external_request_id = ?`,
        )
        .get(validPayload.externalRequestId),
    ).toEqual({
      document_url: validPayload.documentUrl,
      replacement_availability: "yes",
      replacement_details: null,
      request_kind: "excuse",
    });

    const replay = await send(validPayload);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({
      data: { idempotentReplay: true },
    });
  });

  it("rejects a department fallback when the employee is not on the roster", async () => {
    database
      .prepare(
        `insert into users (
          id, email, display_name, role, password_hash, password_salt,
          must_change_password, is_active
        ) values ('radiology-manager', 'radiology.manager@example.test',
          'Radiology Manager', 'manager', 'hash', 'salt', 0, 1)`,
      )
      .run();
    database
      .prepare(
        `update department_manager_assignments
         set manager_user_id = 'radiology-manager', version = version + 1
         where department_code = 'radiology'`,
      )
      .run();

    const response = await send({
      ...validPayload,
      departmentCode: "radiology",
      employeeEmail: "new.employee@example.test",
      externalRequestId: "google-forms-excuse:explicit-department",
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      error: { code: "UNKNOWN_EMPLOYEE" },
    });
    expect(
      database
        .prepare(
          `select count(*) as count
           from leave_requests where external_request_id = ?`,
        )
        .get("google-forms-excuse:explicit-department"),
    ).toEqual({ count: 0 });
  });

  it("returns UNKNOWN_EMPLOYEE when neither roster email nor department resolves", async () => {
    const response = await send({
      ...validPayload,
      employeeEmail: "missing@example.test",
      externalRequestId: "google-forms-excuse:unknown-employee",
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      error: { code: "UNKNOWN_EMPLOYEE" },
    });
  });

  it("rejects invalid timing before storage", async () => {
    const response = await send({ ...validPayload, endTime: "09:45" });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      error: {
        code: "VALIDATION_FAILED",
        details: [expect.objectContaining({ field: "endTime" })],
      },
    });
  });
});
