import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  copyExcuseRequestSnapshotCycle,
  createExcuseBalanceAdjustment,
  creditExcuseRequest,
  debitExcuseRequest,
  getEmployeeExcuseBalance,
  getExcuseBalanceSummary,
  getExcuseRequestImpact,
  insertExcuseRequestSnapshot,
  validateExcuseRequestDebit,
} from "@/lib/database/excuse-balance-repository";

const migrationsDirectory = path.resolve(process.cwd(), "database/migrations");
const migrationSql = fs
  .readdirSync(migrationsDirectory)
  .filter((fileName) => fileName.endsWith(".sql"))
  .sort()
  .map((fileName) =>
    fs.readFileSync(path.join(migrationsDirectory, fileName), "utf8"),
  )
  .join("\n");

const employeeId = "nursing:sample_alpha";
const actorId = "director:excuse-balance-test";

let database: DatabaseSync;

function insertExcuse(id: string, date = "2026-08-10"): void {
  database
    .prepare(
      `insert into leave_requests (
        id, external_request_id, employee_id, employee_name, employee_email,
        department_code, leave_type_code, leave_category, leave_category_code,
        start_date, end_date, start_time, end_time, reason, notes, status,
        source, payload_hash, submitted_at, approval_cycle, version,
        request_kind, replacement_availability
      ) values (
        ?, ?, ?, 'Submitted Name', 'assistant.alpha@example.test', 'nursing',
        'excuse_60_minutes', 'Excuse', 'excuse', ?, ?, '09:00', '10:00',
        'Appointment', '', 'pending', 'google_forms_excuse', ?,
        '2026-08-01T09:00:00.000Z', 1, 1, 'excuse', 'yes'
      )`,
    )
    .run(id, `external:${id}`, employeeId, date, date, "a".repeat(64));
  insertExcuseRequestSnapshot(database, {
    approvalCycle: 1,
    employeeId,
    minutes: 60,
    month: date.slice(0, 7),
    requestId: id,
  });
}

beforeEach(() => {
  database = new DatabaseSync(":memory:");
  database.exec("pragma foreign_keys = on");
  database.exec(migrationSql);
  database
    .prepare(
      `insert into users (
        id, email, display_name, role, password_hash, password_salt,
        must_change_password
      ) values (?, 'director.balance@example.test', 'Balance Director',
        'director', 'hash', 'salt', 0)`,
    )
    .run(actorId);
});

afterEach(() => database.close());

describe("SQLite monthly excuse balance repository", () => {
  it("shows pending demand, debits only final approval, and restores cancellation", () => {
    insertExcuse("excuse-balance-one");

    const pending = getExcuseBalanceSummary(database, {
      month: "2026-08",
    }).find((balance) => balance.employeeId === employeeId);
    expect(pending).toMatchObject({
      availableMinutes: 240,
      entitlementMinutes: 240,
      pendingMinutes: 60,
      usedMinutes: 0,
    });
    expect(
      getExcuseRequestImpact(database, {
        approvalCycle: 1,
        employeeId,
        requestId: "excuse-balance-one",
        status: "pending",
      }),
    ).toMatchObject({
      availableAfterApproval: 180,
      requestedMinutes: 60,
    });

    database.exec("begin immediate");
    expect(
      validateExcuseRequestDebit(database, {
        approvalCycle: 1,
        employeeId,
        requestId: "excuse-balance-one",
      }),
    ).toMatchObject({ kind: "ok" });
    expect(
      database
        .prepare(
          `select count(*) as count from excuse_balance_ledger
           where leave_request_id = ?`,
        )
        .get("excuse-balance-one"),
    ).toEqual({ count: 0 });
    database.exec("commit");

    database.exec("begin immediate");
    expect(
      debitExcuseRequest(database, {
        actorUserId: actorId,
        approvalCycle: 1,
        employeeId,
        note: null,
        requestId: "excuse-balance-one",
      }),
    ).toMatchObject({ kind: "ok" });
    database
      .prepare("update leave_requests set status = 'approved' where id = ?")
      .run("excuse-balance-one");
    database.exec("commit");

    expect(
      getEmployeeExcuseBalance(database, employeeId, "2026-08"),
    ).toMatchObject({
      balance: { availableMinutes: 180, pendingMinutes: 0, usedMinutes: 60 },
      ledger: [{ entryType: "request_debit", minutesDelta: -60 }],
    });

    database.exec("begin immediate");
    creditExcuseRequest(database, {
      actorUserId: actorId,
      approvalCycle: 1,
      note: "Employee withdrew the request",
      requestId: "excuse-balance-one",
    });
    database
      .prepare("update leave_requests set status = 'cancelled' where id = ?")
      .run("excuse-balance-one");
    database.exec("commit");

    const restored = getEmployeeExcuseBalance(database, employeeId, "2026-08");
    expect(restored).toMatchObject({
      balance: { availableMinutes: 240, usedMinutes: 0, version: 3 },
    });
    expect(restored?.ledger).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          entryType: "request_credit",
          minutesDelta: 60,
        }),
        expect.objectContaining({
          entryType: "request_debit",
          minutesDelta: -60,
        }),
      ]),
    );
  });

  it("blocks an over-balance approval and preserves immutable cycles", () => {
    insertExcuse("excuse-balance-two");
    const adjusted = createExcuseBalanceAdjustment(
      database,
      actorId,
      employeeId,
      {
        minutesDelta: -210,
        month: "2026-08",
        note: "Carry-in correction",
        version: 1,
      },
    );
    expect(adjusted).toMatchObject({
      detail: { balance: { availableMinutes: 30, version: 2 } },
      kind: "ok",
    });
    expect(
      createExcuseBalanceAdjustment(database, actorId, employeeId, {
        minutesDelta: 30,
        month: "2026-08",
        note: "Stale adjustment",
        version: 1,
      }),
    ).toEqual({ kind: "conflict" });

    database.exec("begin immediate");
    expect(
      debitExcuseRequest(database, {
        actorUserId: actorId,
        approvalCycle: 1,
        employeeId,
        note: null,
        requestId: "excuse-balance-two",
      }),
    ).toEqual({
      balance: {
        availableMinutes: 30,
        month: "2026-08",
        requestedMinutes: 60,
      },
      kind: "insufficient_excuse_balance",
    });
    database.exec("rollback");

    copyExcuseRequestSnapshotCycle(database, {
      fromCycle: 1,
      requestId: "excuse-balance-two",
      toCycle: 2,
    });
    database
      .prepare("update leave_requests set approval_cycle = 2 where id = ?")
      .run("excuse-balance-two");
    expect(
      getExcuseRequestImpact(database, {
        approvalCycle: 2,
        employeeId,
        requestId: "excuse-balance-two",
        status: "pending",
      }),
    ).toMatchObject({ month: "2026-08", requestedMinutes: 60 });
    expect(
      database
        .prepare(
          `select count(*) as count from excuse_request_charges
           where leave_request_id = ?`,
        )
        .get("excuse-balance-two"),
    ).toEqual({ count: 2 });
  });
});
