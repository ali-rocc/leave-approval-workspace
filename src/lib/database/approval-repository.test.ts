import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  assignApprovalRequest,
  getApprovalRequestDetail,
  getWorkflowSettings,
  listApprovalRequests,
  performApprovalAction,
  updateLeaveRequestDates,
} from "@/lib/database/approval-repository";
import { storeLeaveRequest } from "@/lib/database/leave-request-repository";
import {
  requestListQuerySchema,
  type ApprovalActor,
  type ApprovalMutationResult,
  type RequestDetail,
} from "@/lib/domain/approval";
import type { ExcuseRequestSubmission } from "@/lib/domain/excuse-request";
import { excuseRequestSubmissionSchema } from "@/lib/domain/excuse-request";
import type { LeaveRequestSubmission } from "@/lib/domain/leave-request";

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

const director: ApprovalActor = {
  displayName: "Sample Medical Director",
  email: "director@example.test",
  id: "director-1",
  role: "director",
};
const manager: ApprovalActor = {
  displayName: "Sample Direct Supervisor",
  email: "supervisor@example.test",
  id: "manager-1",
  role: "manager",
};
const otherManager: ApprovalActor = {
  displayName: "Other Direct Supervisor",
  email: "other.supervisor@example.test",
  id: "manager-2",
  role: "manager",
};
const hrManager: ApprovalActor = {
  displayName: "Sample HR Manager",
  email: "hr@example.test",
  id: "hr-manager-1",
  role: "hr_manager",
};

let database: DatabaseSync;
let sequence = 0;

function insertUser(actor: ApprovalActor): void {
  database
    .prepare(
      `
        insert into users (
          id, email, display_name, role, password_hash, password_salt,
          must_change_password, is_active
        ) values (?, ?, ?, ?, 'hash', 'salt', 0, 1)
      `,
    )
    .run(actor.id, actor.email, actor.displayName, actor.role);
}

function submission(
  overrides: Partial<LeaveRequestSubmission> = {},
): LeaveRequestSubmission {
  sequence += 1;
  return {
    departmentCode: "laboratory",
    employeeEmail: `employee.${sequence}@example.test`,
    employeeName: `Sample Employee ${sequence}`,
    endDate: "2026-08-10",
    endTime: null,
    externalRequestId: `approval-test-${sequence}`,
    leaveType: "full_day",
    leaveCategory: "Sick Leave",
    notes: "",
    reason: "Leave reason",
    source: "google_forms",
    startDate: "2026-08-10",
    startTime: null,
    submittedAt: "2026-07-23T08:00:00.000Z",
    supervisorEmail: manager.email,
    ...overrides,
  };
}

function createRequest(overrides: Partial<LeaveRequestSubmission> = {}) {
  const result = storeLeaveRequest(database, submission(overrides));
  if (result.kind !== "created") throw new Error(`Unexpected ${result.kind}`);
  return result.request;
}

function createExcuse(overrides: Partial<ExcuseRequestSubmission> = {}) {
  sequence += 1;
  const result = storeLeaveRequest(
    database,
    excuseRequestSubmissionSchema.parse({
      employeeEmail: "assistant.alpha@example.test",
      employeeName: "Sample Dental Assistant Alpha",
      endDate: "2026-08-10",
      endTime: "11:00",
      externalRequestId: `approval-excuse-${sequence}`,
      leaveCategory: "Excuse",
      leaveType: "excuse_120_minutes",
      notes: "",
      reason: "Appointment",
      replacementAvailability: "yes",
      requestKind: "excuse",
      source: "google_forms_excuse",
      startDate: "2026-08-10",
      startTime: "09:00",
      submittedAt: "2026-07-23T08:00:00.000Z",
      supervisorEmail: manager.email,
      ...overrides,
    }),
  );
  if (result.kind !== "created") throw new Error(`Unexpected ${result.kind}`);
  return result.request;
}

function listQuery(overrides: Record<string, unknown> = {}) {
  return requestListQuerySchema.parse({ view: "all", ...overrides });
}

function unwrap(result: ApprovalMutationResult): RequestDetail {
  if (result.kind !== "ok") {
    throw new Error(`Expected successful mutation, received ${result.kind}`);
  }
  return result.request;
}

function approveSupervisor(
  requestId: string,
  version: number,
  actor: ApprovalActor = manager,
): RequestDetail {
  return unwrap(
    performApprovalAction(database, actor, requestId, {
      action: "approve",
      coverageConfirmed: true,
      version,
    }),
  );
}

function approveHr(requestId: string, version: number): RequestDetail {
  return unwrap(
    performApprovalAction(database, hrManager, requestId, {
      action: "approve",
      balanceVerified: true,
      version,
    }),
  );
}

function advanceToDirector(requestId: string, version = 1): RequestDetail {
  const supervisorApproved = approveSupervisor(requestId, version);
  return approveHr(requestId, supervisorApproved.version);
}

function approveFully(requestId: string, version = 1): RequestDetail {
  const hrApproved = advanceToDirector(requestId, version);
  return unwrap(
    performApprovalAction(database, director, requestId, {
      action: "approve",
      version: hrApproved.version,
    }),
  );
}

beforeEach(() => {
  database = new DatabaseSync(":memory:");
  database.exec("pragma foreign_keys = on");
  database.exec(migrationSql);
  insertUser(director);
  insertUser(manager);
  insertUser(otherManager);
  insertUser(hrManager);
});

afterEach(() => {
  database.close();
});

describe("three-stage approval repository", () => {
  it.each([
    ["Sick Leave", "sick_leave"],
    ["Emergency Leave", "emergency_leave"],
    ["Scientific Leave", "scientific_leave"],
    ["Maternity Leave", "maternity_leave"],
    ["Unpaid Leave", "unpaid_leave"],
    ["Bereavement Leave", "bereavement_leave"],
    ["Marriage Leave", "marriage_leave"],
  ])(
    "keeps %s outside Annual Leave accounting",
    (leaveCategory, leaveCategoryCode) => {
      const employeeId = "laboratory:sample_alpha";
      const before = database
        .prepare(
          `select entitlement_days + coalesce((
             select sum(days_delta) from annual_leave_ledger
             where employee_id = account.employee_id and leave_year = account.leave_year
           ), 0) as available_days
           from annual_leave_accounts account
           where employee_id = ? and leave_year = 2026`,
        )
        .get(employeeId) as { available_days: number };
      const request = createRequest({
        employeeEmail: "laboratory.alpha@example.test",
        employeeName: "Sample Laboratory Alpha",
        leaveCategory,
      });

      expect(request.leaveCategoryCode).toBe(leaveCategoryCode);
      const approved = approveFully(request.id);
      expect(approved.status).toBe("approved");
      expect(
        database
          .prepare(
            "select count(*) as count from annual_leave_ledger where leave_request_id = ?",
          )
          .get(request.id),
      ).toEqual({ count: 0 });
      expect(
        database
          .prepare(
            `select entitlement_days + coalesce((
               select sum(days_delta) from annual_leave_ledger
               where employee_id = account.employee_id and leave_year = account.leave_year
             ), 0) as available_days
             from annual_leave_accounts account
             where employee_id = ? and leave_year = 2026`,
          )
          .get(employeeId),
      ).toEqual(before);
    },
  );

  it("filters canonical leave history by employee, category, department, status, source, and overlapping dates", () => {
    const sick = createRequest({
      employeeEmail: "laboratory.alpha@example.test",
      employeeName: "Sample Laboratory Alpha",
      endDate: "2026-03-05",
      leaveCategory: "Sick Leave",
      startDate: "2026-03-01",
    });
    const emergency = createRequest({
      departmentCode: "reception",
      employeeEmail: "reception.alpha@example.test",
      employeeName: "Sample Reception Alpha",
      endDate: "2026-05-12",
      leaveCategory: "Emergency Leave",
      startDate: "2026-05-10",
    });
    database
      .prepare(
        "update leave_requests set status = 'rejected', source = 'manual_import' where id = ?",
      )
      .run(emergency.id);

    const expectOnly = (filters: Record<string, unknown>, id: string) => {
      expect(
        listApprovalRequests(database, director, listQuery(filters)),
      ).toMatchObject({
        kind: "ok",
        requests: [{ id }],
        total: 1,
      });
    };
    expectOnly({ employeeId: "laboratory:sample_alpha" }, sick.id);
    expectOnly({ category: "sick_leave" }, sick.id);
    expectOnly({ department: "reception" }, emergency.id);
    expectOnly({ status: "rejected" }, emergency.id);
    expectOnly({ source: "manual_import" }, emergency.id);
    expectOnly({ from: "2026-03-03", to: "2026-03-03" }, sick.id);
  });
  it("requires supervisor coverage, HR balance verification, and final director approval in order", () => {
    const request = createRequest();

    expect(
      performApprovalAction(database, manager, request.id, {
        action: "approve",
        version: 1,
      }),
    ).toEqual({
      kind: "invalid",
      message: "Confirm department coverage before supervisor approval",
    });

    const supervisorApproved = approveSupervisor(request.id, 1);
    expect(supervisorApproved).toMatchObject({
      decisionState: "supervisor_approved",
      status: "pending",
      version: 2,
      workflowStage: "hr_review",
    });
    expect(
      performApprovalAction(database, director, request.id, {
        action: "approve",
        version: 2,
      }),
    ).toEqual({ kind: "forbidden" });
    expect(
      performApprovalAction(database, hrManager, request.id, {
        action: "approve",
        version: 2,
      }),
    ).toEqual({
      kind: "invalid",
      message: "Confirm the employee balance check before HR approval",
    });

    const hrApproved = approveHr(request.id, 2);
    expect(hrApproved).toMatchObject({
      decisionState: "hr_approved",
      status: "pending",
      version: 3,
      workflowStage: "director_review",
    });
    expect(
      performApprovalAction(database, manager, request.id, {
        action: "approve",
        coverageConfirmed: true,
        version: 3,
      }),
    ).toEqual({ kind: "forbidden" });

    const approved = unwrap(
      performApprovalAction(database, director, request.id, {
        action: "approve",
        version: 3,
      }),
    );
    expect(approved).toMatchObject({
      decisionState: "director_approved",
      status: "approved",
      version: 4,
      workflowStage: "complete",
    });
    expect(approved.audit).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "approve",
          coverageConfirmed: true,
          stage: "supervisor_review",
        }),
        expect.objectContaining({
          action: "approve",
          balanceVerified: true,
          stage: "hr_review",
        }),
        expect.objectContaining({
          action: "approve",
          balanceVerified: null,
          coverageConfirmed: null,
          stage: "director_review",
        }),
      ]),
    );
  });

  it("enforces the actor scope and exposes only the current stage as action-needed", () => {
    const request = createRequest();

    expect(
      getApprovalRequestDetail(database, otherManager, request.id),
    ).toEqual({ kind: "forbidden" });
    expect(
      listApprovalRequests(
        database,
        manager,
        listQuery({ view: "action_needed" }),
      ),
    ).toMatchObject({
      kind: "ok",
      requests: [{ id: request.id, workflowStage: "supervisor_review" }],
      total: 1,
    });
    expect(
      listApprovalRequests(
        database,
        hrManager,
        listQuery({ assignedToMe: true, view: "action_needed" }),
      ),
    ).toMatchObject({ kind: "ok", requests: [], total: 0 });

    const supervisorApproved = approveSupervisor(request.id, 1);
    expect(
      listApprovalRequests(
        database,
        hrManager,
        listQuery({ view: "action_needed" }),
      ),
    ).toMatchObject({
      kind: "ok",
      requests: [{ id: request.id, workflowStage: "hr_review" }],
      summary: {
        hrApproved: 0,
        pending: 1,
        supervisorApproved: 1,
      },
      total: 1,
    });
    expect(
      listApprovalRequests(
        database,
        director,
        listQuery({ assignedToMe: true, view: "action_needed" }),
      ),
    ).toMatchObject({ kind: "ok", requests: [], total: 0 });

    approveHr(request.id, supervisorApproved.version);
    expect(
      listApprovalRequests(
        database,
        director,
        listQuery({ assignedToMe: true, view: "action_needed" }),
      ),
    ).toMatchObject({
      kind: "ok",
      requests: [{ id: request.id, workflowStage: "director_review" }],
      summary: { hrApproved: 1, pending: 1, supervisorApproved: 0 },
      total: 1,
    });
  });

  it("allows each review stage to reject with a note and permits only the director to reopen", () => {
    const supervisorRejected = createRequest();
    expect(
      performApprovalAction(database, manager, supervisorRejected.id, {
        action: "reject",
        version: 1,
      }),
    ).toEqual({
      kind: "invalid",
      message: "A note is required for this action",
    });
    expect(
      performApprovalAction(database, manager, supervisorRejected.id, {
        action: "reject",
        note: "No replacement is available",
        version: 1,
      }),
    ).toMatchObject({ kind: "ok", request: { status: "rejected" } });
    expect(
      performApprovalAction(database, manager, supervisorRejected.id, {
        action: "reopen",
        note: "Try again",
        version: 2,
      }),
    ).toEqual({ kind: "forbidden" });

    const reopened = unwrap(
      performApprovalAction(database, director, supervisorRejected.id, {
        action: "reopen",
        note: "A replacement is now available",
        version: 2,
      }),
    );
    expect(reopened).toMatchObject({
      approvalCycle: 2,
      approvalMode: "supervisor_then_director",
      decisionState: "awaiting_supervisor",
      status: "pending",
      version: 3,
      workflowStage: "supervisor_review",
    });

    const hrRejected = createRequest();
    const supervisorApproved = approveSupervisor(hrRejected.id, 1);
    expect(
      performApprovalAction(database, hrManager, hrRejected.id, {
        action: "reject",
        note: "Balance is unavailable",
        version: supervisorApproved.version,
      }),
    ).toMatchObject({ kind: "ok", request: { status: "rejected" } });

    const directorRejected = createRequest();
    const hrApproved = advanceToDirector(directorRejected.id);
    expect(
      performApprovalAction(database, director, directorRejected.id, {
        action: "reject",
        note: "Final medical-director rejection",
        version: hrApproved.version,
      }),
    ).toMatchObject({ kind: "ok", request: { status: "rejected" } });
  });

  it("supports director assignment at supervisor review but never an early override", () => {
    const request = createRequest({ supervisorEmail: "missing@example.test" });
    expect(
      getApprovalRequestDetail(database, director, request.id),
    ).toMatchObject({
      kind: "ok",
      request: {
        allowedActions: ["cancel"],
        assignedManager: null,
        canAssign: true,
        decisionState: "awaiting_supervisor",
      },
    });
    expect(
      performApprovalAction(database, director, request.id, {
        action: "override_approve",
        note: "Attempted bypass",
        version: 1,
      }),
    ).toMatchObject({ kind: "invalid" });

    const assigned = assignApprovalRequest(database, director, request.id, {
      managerUserId: otherManager.id,
      version: 1,
    });
    expect(assigned).toMatchObject({
      kind: "ok",
      request: {
        assignedManager: { id: otherManager.id },
        version: 2,
        workflowStage: "supervisor_review",
      },
    });
    expect(
      assignApprovalRequest(database, director, request.id, {
        managerUserId: manager.id,
        version: 1,
      }),
    ).toEqual({ kind: "conflict" });
    expect(
      performApprovalAction(database, otherManager, request.id, {
        action: "approve",
        coverageConfirmed: true,
        version: 2,
      }),
    ).toMatchObject({
      kind: "ok",
      request: { workflowStage: "hr_review" },
    });
    expect(
      assignApprovalRequest(database, director, request.id, {
        managerUserId: manager.id,
        version: 3,
      }),
    ).toMatchObject({
      kind: "invalid",
      message:
        "Only requests awaiting direct supervisor review can be assigned",
    });
  });

  it("restarts date amendments in a new staged cycle and preserves immutable history", () => {
    const request = createRequest();
    const supervisorApproved = approveSupervisor(request.id, 1);

    expect(
      updateLeaveRequestDates(database, manager, request.id, {
        endDate: "2026-08-12",
        note: "Employee changed the requested dates",
        startDate: "2026-08-11",
        version: supervisorApproved.version,
      }),
    ).toEqual({ kind: "forbidden" });

    const revised = updateLeaveRequestDates(database, director, request.id, {
      endDate: "2026-08-12",
      note: "Employee changed the requested dates",
      startDate: "2026-08-11",
      version: supervisorApproved.version,
    });
    expect(revised).toMatchObject({
      kind: "ok",
      request: {
        approvalCycle: 2,
        approvalMode: "supervisor_then_director",
        decisionState: "awaiting_supervisor",
        endDate: "2026-08-12",
        startDate: "2026-08-11",
        version: 3,
        workflowStage: "supervisor_review",
      },
    });
    if (revised.kind !== "ok") throw new Error("Expected date amendment");
    expect(revised.request.audit).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "approve",
          approvalCycle: 1,
          kind: "approval_action",
        }),
        expect.objectContaining({
          action: "edit_dates",
          approvalCycle: 2,
          kind: "date_change",
          previousApprovalCycle: 1,
        }),
      ]),
    );
    expect(() =>
      database
        .prepare(
          "update leave_request_date_changes set note = 'changed' where leave_request_id = ?",
        )
        .run(request.id),
    ).toThrow("leave request date changes are immutable");
  });

  it("validates annual balance at HR review and debits only at director approval", () => {
    const request = createRequest({
      employeeEmail: "laboratory.alpha@example.test",
      employeeName: "Sample Laboratory Alpha",
      endDate: "2026-08-10",
      leaveCategory: "Annual Leave",
      startDate: "2026-08-08",
    });

    const supervisorApproved = approveSupervisor(request.id, 1);
    expect(
      database
        .prepare(
          "select count(*) as count from annual_leave_ledger where leave_request_id = ?",
        )
        .get(request.id),
    ).toEqual({ count: 0 });
    const hrApproved = approveHr(request.id, supervisorApproved.version);
    expect(hrApproved).toMatchObject({
      annualLeaveImpacts: [
        {
          availableDays: 21,
          chargeDays: 3,
          year: 2026,
        },
      ],
      status: "pending",
    });
    expect(
      database
        .prepare(
          "select count(*) as count from annual_leave_ledger where leave_request_id = ?",
        )
        .get(request.id),
    ).toEqual({ count: 0 });

    const approved = unwrap(
      performApprovalAction(database, director, request.id, {
        action: "approve",
        version: hrApproved.version,
      }),
    );
    expect(approved).toMatchObject({
      annualLeaveImpacts: [{ availableDays: 18, chargeDays: 3 }],
      status: "approved",
    });
    expect(
      database
        .prepare(
          `select approval_cycle, days_delta, entry_type
           from annual_leave_ledger where leave_request_id = ?`,
        )
        .all(request.id),
    ).toEqual([
      { approval_cycle: 1, days_delta: -3, entry_type: "request_debit" },
    ]);

    const cancelled = unwrap(
      performApprovalAction(database, director, request.id, {
        action: "cancel",
        note: "Employee returned and withdrew the leave",
        version: approved.version,
      }),
    );
    expect(cancelled.status).toBe("cancelled");
    expect(
      database
        .prepare(
          `select entry_type, days_delta from annual_leave_ledger
           where leave_request_id = ? order by entry_type`,
        )
        .all(request.id),
    ).toEqual([
      { days_delta: 3, entry_type: "request_credit" },
      { days_delta: -3, entry_type: "request_debit" },
    ]);
  });

  it("blocks an annual request at HR review when the balance is insufficient", () => {
    const request = createRequest({
      employeeEmail: "laboratory.alpha@example.test",
      employeeName: "Sample Laboratory Alpha",
      endDate: "2026-08-10",
      leaveCategory: "Annual Leave",
      startDate: "2026-08-08",
    });
    database
      .prepare(
        `insert into annual_leave_ledger (
          id, employee_id, leave_year, entry_type, days_delta,
          actor_user_id, note
        ) values (?, ?, 2026, 'manual_adjustment', -19, ?, ?)`,
      )
      .run(
        "low-annual-balance",
        request.employeeId,
        director.id,
        "Test adjustment",
      );

    const supervisorApproved = approveSupervisor(request.id, 1);
    expect(
      performApprovalAction(database, hrManager, request.id, {
        action: "approve",
        balanceVerified: true,
        version: supervisorApproved.version,
      }),
    ).toEqual({
      balances: [{ availableDays: 2, requestedDays: 3, year: 2026 }],
      kind: "insufficient_annual_leave",
    });
    expect(
      database
        .prepare("select status, version from leave_requests where id = ?")
        .get(request.id),
    ).toEqual({ status: "pending", version: 2 });
    expect(
      database
        .prepare(
          "select count(*) as count from approval_actions where leave_request_id = ?",
        )
        .get(request.id),
    ).toEqual({ count: 1 });
  });

  it("validates excuse balance at HR review and debits only at director approval", () => {
    const request = createExcuse({
      endTime: "10:00",
      leaveType: "excuse_60_minutes",
    });
    const supervisorApproved = approveSupervisor(request.id, 1);
    const hrApproved = approveHr(request.id, supervisorApproved.version);

    expect(hrApproved).toMatchObject({
      excuseBalanceImpact: {
        availableMinutes: 240,
        month: "2026-08",
        requestedMinutes: 60,
        usedMinutes: 0,
      },
      status: "pending",
    });
    expect(
      database
        .prepare(
          "select count(*) as count from excuse_balance_ledger where leave_request_id = ?",
        )
        .get(request.id),
    ).toEqual({ count: 0 });

    const approved = unwrap(
      performApprovalAction(database, director, request.id, {
        action: "approve",
        version: hrApproved.version,
      }),
    );
    expect(approved).toMatchObject({
      excuseBalanceImpact: {
        availableMinutes: 180,
        requestedMinutes: 60,
        usedMinutes: 60,
      },
      status: "approved",
    });
    expect(
      database
        .prepare(
          "select sum(minutes_delta) as minutes from excuse_balance_ledger where leave_request_id = ?",
        )
        .get(request.id),
    ).toEqual({ minutes: -60 });
  });

  it("reopens cancelled annual leave into a new cycle without losing old accounting history", () => {
    const request = createRequest({
      employeeEmail: "laboratory.alpha@example.test",
      employeeName: "Sample Laboratory Alpha",
      endDate: "2026-08-02",
      leaveCategory: "Annual Leave",
      startDate: "2026-08-01",
    });
    const approved = approveFully(request.id);
    const cancelled = unwrap(
      performApprovalAction(database, director, request.id, {
        action: "cancel",
        note: "The first leave was withdrawn",
        version: approved.version,
      }),
    );
    const reopened = unwrap(
      performApprovalAction(database, director, request.id, {
        action: "reopen",
        note: "The employee resubmitted the leave",
        version: cancelled.version,
      }),
    );
    expect(reopened).toMatchObject({
      approvalCycle: 2,
      decisionState: "awaiting_supervisor",
      status: "pending",
      workflowStage: "supervisor_review",
    });
    expect(
      database
        .prepare(
          `select approval_cycle, count(*) as count
           from annual_leave_request_dates where leave_request_id = ?
           group by approval_cycle order by approval_cycle`,
        )
        .all(request.id),
    ).toEqual([
      { approval_cycle: 1, count: 2 },
      { approval_cycle: 2, count: 2 },
    ]);

    const reapproved = approveFully(request.id, reopened.version);
    expect(reapproved).toMatchObject({
      approvalCycle: 2,
      status: "approved",
    });
    expect(
      database
        .prepare(
          `select approval_cycle, entry_type, days_delta
           from annual_leave_ledger where leave_request_id = ?
           order by approval_cycle, entry_type`,
        )
        .all(request.id),
    ).toEqual(
      expect.arrayContaining([
        { approval_cycle: 1, days_delta: 2, entry_type: "request_credit" },
        { approval_cycle: 1, days_delta: -2, entry_type: "request_debit" },
        { approval_cycle: 2, days_delta: -2, entry_type: "request_debit" },
      ]),
    );
  });

  it("keeps terminal requests in history and reports the three pending states separately", () => {
    const awaitingSupervisor = createRequest();
    const awaitingHr = createRequest();
    const awaitingDirector = createRequest();
    const approved = createRequest();
    const rejected = createRequest();
    const cancelled = createRequest();

    approveSupervisor(awaitingHr.id, 1);
    advanceToDirector(awaitingDirector.id);
    approveFully(approved.id);
    unwrap(
      performApprovalAction(database, manager, rejected.id, {
        action: "reject",
        note: "No replacement is available",
        version: 1,
      }),
    );
    const approvedForCancellation = approveFully(cancelled.id);
    unwrap(
      performApprovalAction(database, director, cancelled.id, {
        action: "cancel",
        note: "The request was withdrawn",
        version: approvedForCancellation.version,
      }),
    );

    const history = listApprovalRequests(database, director, listQuery());
    expect(history).toMatchObject({
      kind: "ok",
      summary: {
        approved: 1,
        cancelled: 1,
        hrApproved: 1,
        pending: 3,
        rejected: 1,
        supervisorApproved: 1,
        total: 6,
      },
      total: 6,
    });

    expect(
      listApprovalRequests(
        database,
        director,
        listQuery({ view: "action_needed" }),
      ),
    ).toMatchObject({
      kind: "ok",
      requests: [{ id: awaitingDirector.id }],
      total: 1,
    });
    expect(
      listApprovalRequests(
        database,
        hrManager,
        listQuery({ decisionState: "supervisor_approved" }),
      ),
    ).toMatchObject({
      kind: "ok",
      requests: [{ id: awaitingHr.id }],
      total: 1,
    });
    expect(awaitingSupervisor.id).not.toBe(awaitingHr.id);
  });

  it("rejects stale actions and atomically rolls back a failed audit insert", () => {
    const request = createRequest();
    const initialHistory = database
      .prepare(
        "select count(*) as count from leave_request_status_history where leave_request_id = ?",
      )
      .get(request.id);

    expect(
      performApprovalAction(database, manager, request.id, {
        action: "approve",
        coverageConfirmed: true,
        version: 99,
      }),
    ).toEqual({ kind: "conflict" });

    database.exec(`
      create trigger test_reject_approval_action
      before insert on approval_actions
      begin
        select raise(abort, 'forced approval action failure');
      end;
    `);
    expect(() => approveSupervisor(request.id, 1)).toThrow(
      "forced approval action failure",
    );
    expect(
      database
        .prepare("select status, version from leave_requests where id = ?")
        .get(request.id),
    ).toEqual({ status: "pending", version: 1 });
    expect(
      database
        .prepare(
          "select count(*) as count from approval_actions where leave_request_id = ?",
        )
        .get(request.id),
    ).toEqual({ count: 0 });
    expect(
      database
        .prepare(
          "select count(*) as count from leave_request_status_history where leave_request_id = ?",
        )
        .get(request.id),
    ).toEqual(initialHistory);
  });

  it("keeps approval actions immutable and retains the fixed workflow setting", () => {
    const request = createRequest();
    approveFully(request.id);
    expect(getWorkflowSettings(database).approvalMode).toBe(
      "supervisor_then_director",
    );
    expect(() =>
      database.prepare("update approval_actions set note = 'changed'").run(),
    ).toThrow("approval actions are immutable");
    expect(() =>
      database.prepare("delete from approval_actions").run(),
    ).toThrow("approval actions are immutable");
  });
});
