import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { PostgresClient } from "@/lib/database/postgres";
import { storeLeaveRequestPostgres } from "@/lib/database/postgres-leave-request-repository";
import { isPostgresDatabase } from "@/lib/database/runtime-database";

import {
  type LeaveRequestSubmission,
  validateLeaveTiming,
} from "@/lib/domain/leave-request";
import type { ExcuseRequestSubmission } from "@/lib/domain/excuse-request";
import { resolveActiveRosterEmployee } from "@/lib/database/employee-repository";
import {
  calculateAnnualLeaveSnapshot,
  insertAnnualLeaveSnapshot,
} from "@/lib/database/annual-leave-repository";
import { insertExcuseRequestSnapshot } from "@/lib/database/excuse-balance-repository";

export type RequestSubmission =
  LeaveRequestSubmission | ExcuseRequestSubmission;

export interface StoredLeaveRequest {
  approvalCycle: number;
  approvalMode: "manager_one_step" | "supervisor_then_director";
  createdAt: string;
  departmentCode: string;
  documentUrl: string | null;
  employeeEmail: string;
  employeeId: string | null;
  employeeName: string;
  endDate: string;
  endTime: string | null;
  externalRequestId: string;
  id: string;
  leaveCategory: string | null;
  leaveCategoryCode: string;
  leaveType: string;
  notes: string;
  reason: string;
  replacementAvailability: "yes" | "no" | "other" | null;
  replacementDetails: string | null;
  requestKind: "leave" | "excuse";
  source: string;
  startDate: string;
  startTime: string | null;
  status: string;
  submittedAt: string;
  supervisorEmail: string | null;
  version: number;
}

export type StoreLeaveRequestResult =
  | { kind: "created"; request: StoredLeaveRequest }
  | { kind: "replay"; request: StoredLeaveRequest }
  | { kind: "conflict" }
  | { kind: "unknown_department" }
  | { kind: "unknown_employee" }
  | { kind: "unknown_leave_category" }
  | { kind: "unknown_leave_type" }
  | { kind: "annual_schedule_required" }
  | { kind: "annual_no_chargeable_days" }
  | { kind: "annual_leave_requires_full_day" }
  | {
      kind: "timing_invalid";
      issues: Array<{ field: string; message: string }>;
    };

interface ReferenceRow {
  duration_minutes: number | null;
  is_active: number;
  timing_mode: "full_day" | "timed";
}

interface LeaveCategoryRow {
  code: string;
}

interface StoredLeaveRequestRow {
  approval_cycle: number;
  approval_mode: "manager_one_step" | "supervisor_then_director";
  created_at: string;
  department_code: string;
  document_url: string | null;
  employee_email: string;
  employee_id: string | null;
  employee_name: string;
  end_date: string;
  end_time: string | null;
  external_request_id: string;
  id: string;
  leave_category: string | null;
  leave_category_code: string;
  leave_type_code: string;
  notes: string;
  payload_hash: string;
  reason: string;
  replacement_availability: "yes" | "no" | "other" | null;
  replacement_details: string | null;
  request_kind: "leave" | "excuse";
  source: string;
  start_date: string;
  start_time: string | null;
  status: string;
  submitted_at: string;
  supervisor_email: string | null;
  version: number;
}

const selectStoredRequestSql = `
  select
    id, external_request_id, employee_id, employee_name, employee_email, department_code,
    leave_type_code, leave_category, leave_category_code, start_date, end_date,
    start_time, end_time,
    reason, notes, document_url, status, source, payload_hash, submitted_at,
    created_at, supervisor_email, approval_mode, approval_cycle, version,
    request_kind, replacement_availability, replacement_details
  from leave_requests
  where source = ? and external_request_id = ?
`;

function mapStoredRequest(row: StoredLeaveRequestRow): StoredLeaveRequest {
  return {
    approvalCycle: row.approval_cycle,
    approvalMode: row.approval_mode,
    createdAt: row.created_at,
    departmentCode: row.department_code,
    documentUrl: row.document_url,
    employeeEmail: row.employee_email,
    employeeId: row.employee_id,
    employeeName: row.employee_name,
    endDate: row.end_date,
    endTime: row.end_time,
    externalRequestId: row.external_request_id,
    id: row.id,
    leaveCategory: row.leave_category,
    leaveCategoryCode: row.leave_category_code,
    leaveType: row.leave_type_code,
    notes: row.notes,
    reason: row.reason,
    replacementAvailability: row.replacement_availability,
    replacementDetails: row.replacement_details,
    requestKind: row.request_kind,
    source: row.source,
    startDate: row.start_date,
    startTime: row.start_time,
    status: row.status,
    submittedAt: row.submitted_at,
    supervisorEmail: row.supervisor_email,
    version: row.version,
  };
}

function payloadHash(request: RequestSubmission): string {
  return createHash("sha256")
    .update(JSON.stringify(request), "utf8")
    .digest("hex");
}

export function storeLeaveRequest(
  database: DatabaseSync,
  request: RequestSubmission,
): StoreLeaveRequestResult;
export function storeLeaveRequest(
  database: PostgresClient,
  request: RequestSubmission,
): Promise<StoreLeaveRequestResult>;
export function storeLeaveRequest(
  database: DatabaseSync | PostgresClient,
  request: RequestSubmission,
): StoreLeaveRequestResult | Promise<StoreLeaveRequestResult>;
export function storeLeaveRequest(
  database: DatabaseSync | PostgresClient,
  request: RequestSubmission,
): StoreLeaveRequestResult | Promise<StoreLeaveRequestResult> {
  if (isPostgresDatabase(database)) {
    return storeLeaveRequestPostgres(database, request);
  }
  const isExcuse = "requestKind" in request && request.requestKind === "excuse";
  if (!isExcuse) {
    const requestedDepartment = database
      .prepare("select is_active from departments where code = ?")
      .get(request.departmentCode ?? "") as
      Pick<ReferenceRow, "is_active"> | undefined;
    if (!requestedDepartment || requestedDepartment.is_active !== 1) {
      return { kind: "unknown_department" };
    }
  }
  const rosterEmployee = resolveActiveRosterEmployee(database, {
    departmentCode: request.departmentCode ?? "",
    employeeEmail: request.employeeEmail,
    employeeName: request.employeeName,
  });
  // Monthly excuse allowances belong to a durable roster employee, not to a
  // submitted name or department. An explicit department can route a leave
  // request, but it must never create an unaccounted excuse.
  if (isExcuse && !rosterEmployee) {
    return { kind: "unknown_employee" };
  }
  const effectiveDepartmentCode =
    rosterEmployee?.departmentCode ?? request.departmentCode;
  const department = effectiveDepartmentCode
    ? (database
        .prepare("select is_active from departments where code = ?")
        .get(effectiveDepartmentCode) as
        Pick<ReferenceRow, "is_active"> | undefined)
    : undefined;
  if (!department || department.is_active !== 1) {
    return { kind: "unknown_department" };
  }
  const departmentCode = effectiveDepartmentCode!;

  const leaveType = database
    .prepare(
      "select is_active, timing_mode, duration_minutes from leave_types where code = ?",
    )
    .get(request.leaveType) as ReferenceRow | undefined;
  if (!leaveType || leaveType.is_active !== 1) {
    return { kind: "unknown_leave_type" };
  }

  const timingIssues = validateLeaveTiming(request, {
    durationMinutes: leaveType.duration_minutes,
    timingMode: leaveType.timing_mode,
  });
  if (timingIssues.length > 0) {
    return { kind: "timing_invalid", issues: timingIssues };
  }

  const hash = payloadHash(request);
  const selectStoredRequest = database.prepare(selectStoredRequestSql);

  database.exec("begin immediate");
  try {
    const existing = selectStoredRequest.get(
      request.source,
      request.externalRequestId,
    ) as StoredLeaveRequestRow | undefined;

    if (existing) {
      database.exec("commit");
      return existing.payload_hash === hash
        ? { kind: "replay", request: mapStoredRequest(existing) }
        : { kind: "conflict" };
    }

    const requestedCategory = request.leaveCategory?.trim() ?? "";
    const category = database
      .prepare(
        `
          select code from leave_categories
          where is_active = 1
            and (lower(code) = lower(?) or lower(name) = lower(?))
          limit 1
        `,
      )
      .get(requestedCategory.replace(/\s+/gu, "_"), requestedCategory) as
      LeaveCategoryRow | undefined;
    if (!category) {
      database.exec("rollback");
      return { kind: "unknown_leave_category" };
    }
    const leaveCategoryCode = category.code;
    const isAnnualLeave = !isExcuse && leaveCategoryCode === "annual_leave";
    if (isAnnualLeave && !rosterEmployee) {
      database.exec("rollback");
      return { kind: "unknown_employee" };
    }
    if (isAnnualLeave && request.leaveType !== "full_day") {
      database.exec("rollback");
      return { kind: "annual_leave_requires_full_day" };
    }

    const annualSnapshot = isAnnualLeave
      ? calculateAnnualLeaveSnapshot(database, {
          departmentCode,
          employeeId: rosterEmployee!.id,
          endDate: request.endDate,
          startDate: request.startDate,
        })
      : null;
    if (annualSnapshot?.kind === "annual_schedule_required") {
      database.exec("rollback");
      return { kind: "annual_schedule_required" };
    }
    if (annualSnapshot?.kind === "annual_no_chargeable_days") {
      database.exec("rollback");
      return { kind: "annual_no_chargeable_days" };
    }

    const workflow = database
      .prepare("select approval_mode from workflow_preferences where id = 1")
      .get() as
      | { approval_mode: "manager_one_step" | "supervisor_then_director" }
      | undefined;
    if (!workflow) {
      throw new Error("Workflow preferences are not configured");
    }

    const managerMatchingSupervisor = request.supervisorEmail
      ? (database
          .prepare(
            `
              select id
              from users
              where email = ? and role = 'manager' and is_active = 1
            `,
          )
          .get(request.supervisorEmail) as { id: string } | undefined)
      : undefined;
    const departmentManager = !managerMatchingSupervisor
      ? (database
          .prepare(
            `
              select manager.id
              from department_manager_assignments assignment
              join users manager on manager.id = assignment.manager_user_id
              where assignment.department_code = ?
                and manager.role = 'manager' and manager.is_active = 1
              limit 1
            `,
          )
          .get(departmentCode) as { id: string } | undefined)
      : undefined;
    const leaveRequestId = randomUUID();
    database
      .prepare(
        `
          insert into leave_requests (
            id, external_request_id, employee_id, employee_name, employee_email,
            department_code, leave_type_code, leave_category,
            leave_category_code, start_date, end_date, start_time, end_time,
            reason, notes, document_url, status,
            source, payload_hash, submitted_at, supervisor_email, approval_mode,
            approval_cycle, version, assigned_manager_user_id, request_kind,
            replacement_availability, replacement_details
          ) values (
            @id, @externalRequestId, @employeeId, @employeeName, @employeeEmail,
            @departmentCode, @leaveType, @leaveCategory, @leaveCategoryCode,
            @startDate, @endDate, @startTime, @endTime, @reason, @notes,
            @documentUrl,
            'pending', @source, @payloadHash, @submittedAt, @supervisorEmail,
            @approvalMode, 1, 1, @assignedManagerUserId, @requestKind,
            @replacementAvailability, @replacementDetails
          )
        `,
      )
      .run({
        externalRequestId: request.externalRequestId,
        employeeName: request.employeeName,
        employeeEmail: request.employeeEmail,
        leaveType: request.leaveType,
        startDate: request.startDate,
        endDate: request.endDate,
        startTime: request.startTime,
        endTime: request.endTime,
        reason: request.reason,
        notes: request.notes,
        source: request.source,
        submittedAt: request.submittedAt,
        documentUrl:
          "documentUrl" in request ? (request.documentUrl ?? null) : null,
        id: leaveRequestId,
        leaveCategory: request.leaveCategory ?? null,
        leaveCategoryCode,
        approvalMode: workflow.approval_mode,
        assignedManagerUserId:
          managerMatchingSupervisor?.id ?? departmentManager?.id ?? null,
        departmentCode,
        employeeId: rosterEmployee?.id ?? null,
        payloadHash: hash,
        replacementAvailability:
          "replacementAvailability" in request
            ? request.replacementAvailability
            : null,
        replacementDetails:
          "replacementDetails" in request
            ? (request.replacementDetails ?? null)
            : null,
        requestKind: "requestKind" in request ? request.requestKind : "leave",
        supervisorEmail: request.supervisorEmail ?? null,
      });

    if (annualSnapshot?.kind === "ok") {
      insertAnnualLeaveSnapshot(database, {
        approvalCycle: 1,
        dates: annualSnapshot.dates,
        employeeId: rosterEmployee!.id,
        requestId: leaveRequestId,
      });
    }
    if (isExcuse) {
      if (leaveType.duration_minutes === null) {
        throw new Error("Excuse leave type is missing its fixed duration");
      }
      insertExcuseRequestSnapshot(database, {
        approvalCycle: 1,
        employeeId: rosterEmployee!.id,
        minutes: leaveType.duration_minutes,
        month: request.startDate.slice(0, 7),
        requestId: leaveRequestId,
      });
    }

    const stored = selectStoredRequest.get(
      request.source,
      request.externalRequestId,
    ) as unknown as StoredLeaveRequestRow | undefined;
    if (!stored) {
      throw new Error("Inserted leave request could not be read back");
    }
    database.exec("commit");

    return { kind: "created", request: mapStoredRequest(stored) };
  } catch (error) {
    database.exec("rollback");
    throw error;
  }
}
