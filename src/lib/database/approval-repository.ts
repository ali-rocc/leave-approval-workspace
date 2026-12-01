import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type {
  ApprovalActionInput,
  ApprovalActionName,
  ApprovalActor,
  ApprovalMutationResult,
  DecisionState,
  LeaveRequestDatesMutationResult,
  LeaveRequestDatesUpdateInput,
  RequestAssignmentInput,
  RequestAuditEvent,
  RequestDetail,
  RequestListQuery,
  RequestQueueSummary,
  RequestSummary,
  WorkflowSettings,
  WorkflowSettingsUpdate,
  WorkflowStage,
} from "@/lib/domain/approval";
import type { ApprovalMode } from "@/lib/domain/leave-request";
import type { PostgresClient } from "@/lib/database/postgres";
import {
  assignApprovalRequestPostgres,
  getApprovalRequestDetailPostgres,
  getWorkflowSettingsPostgres,
  listApprovalRequestsPostgres,
  performApprovalActionPostgres,
  updateLeaveRequestDatesPostgres,
  updateWorkflowSettingsPostgres,
} from "@/lib/database/postgres-approval-repository";
import { isPostgresDatabase } from "@/lib/database/runtime-database";
import {
  copyAnnualLeaveSnapshotCycle,
  calculateAnnualLeaveSnapshot,
  creditAnnualLeaveRequest,
  debitAnnualLeaveRequest,
  getAnnualLeaveRequestImpacts,
  insertAnnualLeaveSnapshot,
  validateAnnualLeaveRequestDebit,
} from "@/lib/database/annual-leave-repository";
import {
  copyExcuseRequestSnapshotCycle,
  creditExcuseRequest,
  debitExcuseRequest,
  getExcuseRequestImpact,
  validateExcuseRequestDebit,
} from "@/lib/database/excuse-balance-repository";

type RequestStatus = "pending" | "approved" | "rejected" | "cancelled";

interface RequestRow {
  annual_leave_days: number;
  annual_leave_warning: number;
  approval_cycle: number;
  approval_mode: ApprovalMode;
  assigned_manager_active: number | null;
  assigned_manager_display_name: string | null;
  assigned_manager_email: string | null;
  assigned_manager_role:
    "viewer" | "manager" | "hr_manager" | "director" | null;
  assigned_manager_user_id: string | null;
  department_code: string;
  department_name: string;
  decision_state: DecisionState;
  document_url: string | null;
  duration_minutes: number | null;
  employee_email: string;
  employee_id: string | null;
  employee_name: string;
  end_date: string;
  end_time: string | null;
  id: string;
  external_request_id: string;
  leave_category: string | null;
  leave_category_name: string;
  leave_category_code: string;
  leave_type_code: string;
  notes: string;
  reason: string;
  replacement_availability: "yes" | "no" | "other" | null;
  replacement_details: string | null;
  request_kind: "leave" | "excuse";
  start_date: string;
  start_time: string | null;
  status: RequestStatus;
  source: string;
  submitted_at: string;
  supervisor_email: string | null;
  version: number;
  workflow_stage: WorkflowStage;
}

interface ApprovalActionRow {
  action: ApprovalActionName | "assign" | "unassign";
  actor_display_name: string | null;
  actor_email: string | null;
  actor_user_id: string;
  approval_cycle: number;
  balance_verified: number | null;
  coverage_confirmed: number | null;
  created_at: string;
  id: number;
  note: string | null;
  stage: Exclude<WorkflowStage, "complete">;
  target_display_name: string | null;
  target_email: string | null;
  target_user_id: string | null;
}

interface StatusHistoryRow {
  actor_display_name: string | null;
  actor_email: string | null;
  actor_user_id: string | null;
  changed_at: string;
  id: number;
  new_status: RequestStatus;
  note: string | null;
  previous_status: RequestStatus | null;
}

interface DateChangeRow {
  actor_display_name: string | null;
  actor_email: string | null;
  actor_user_id: string;
  created_at: string;
  id: string;
  new_approval_cycle: number;
  new_end_date: string;
  new_start_date: string;
  note: string;
  previous_approval_cycle: number;
  previous_end_date: string;
  previous_start_date: string;
  request_status: RequestStatus;
}

interface WorkflowRow {
  approval_mode: ApprovalMode;
  updated_at: string;
  updated_by_display_name: string | null;
  updated_by_email: string | null;
  updated_by_user_id: string | null;
}

export type RequestListResult =
  | {
      kind: "ok";
      requests: RequestSummary[];
      summary: RequestQueueSummary;
      total: number;
    }
  | { kind: "forbidden" };

export type RequestDetailResult =
  | { kind: "ok"; request: RequestDetail }
  | { kind: "forbidden" }
  | { kind: "not_found" };

const requestProjectionSql = `
  select
    lr.id,
    lr.external_request_id,
    lr.employee_id,
    coalesce(roster.display_name, lr.employee_name) as employee_name,
    lr.employee_email,
    lr.department_code,
    d.name as department_name,
    lr.leave_type_code,
    leave_type.duration_minutes,
    lr.leave_category,
    lr.leave_category_code,
    category.name as leave_category_name,
    lr.start_date,
    lr.end_date,
    lr.start_time,
    lr.end_time,
    lr.reason,
    lr.notes,
    lr.document_url,
    lr.request_kind,
    lr.replacement_availability,
    lr.replacement_details,
    lr.status,
    lr.source,
    lr.supervisor_email,
    lr.approval_mode,
    lr.approval_cycle,
    lr.version,
    lr.assigned_manager_user_id,
    assigned.display_name as assigned_manager_display_name,
    assigned.email as assigned_manager_email,
    assigned.role as assigned_manager_role,
    assigned.is_active as assigned_manager_active,
    lr.submitted_at,
    case when lr.leave_category_code = 'annual_leave' then (
      select count(*)
      from annual_leave_request_dates annual_date
      where annual_date.leave_request_id = lr.id
        and annual_date.approval_cycle = lr.approval_cycle
    ) else 0 end as annual_leave_days,
    case when lr.status = 'pending'
      and lr.leave_category_code = 'annual_leave'
      and exists (
        select 1
        from annual_leave_request_dates annual_date
        where annual_date.leave_request_id = lr.id
          and annual_date.approval_cycle = lr.approval_cycle
        group by annual_date.leave_year
        having count(*) >
          coalesce((
            select account.entitlement_days
            from annual_leave_accounts account
            where account.employee_id = lr.employee_id
              and account.leave_year = annual_date.leave_year
          ), 21)
          + coalesce((
            select sum(ledger.days_delta)
            from annual_leave_ledger ledger
            where ledger.employee_id = lr.employee_id
              and ledger.leave_year = annual_date.leave_year
          ), 0)
      ) then 1 else 0 end as annual_leave_warning,
    case
      when lr.status = 'approved' and lr.approval_mode = 'supervisor_then_director'
        then 'director_approved'
      when lr.status = 'approved' then 'approved'
      when lr.status = 'rejected' then 'rejected'
      when lr.status = 'cancelled' then 'cancelled'
      when exists (
        select 1
        from approval_actions approval
        where approval.leave_request_id = lr.id
          and approval.approval_cycle = lr.approval_cycle
          and approval.stage = 'hr_review'
          and approval.action = 'approve'
      ) then 'hr_approved'
      when exists (
        select 1
        from approval_actions approval
        where approval.leave_request_id = lr.id
          and approval.approval_cycle = lr.approval_cycle
          and approval.stage = 'supervisor_review'
          and approval.action = 'approve'
      ) then 'supervisor_approved'
      else 'awaiting_supervisor'
    end as decision_state,
    case
      when lr.status <> 'pending' then 'complete'
      when exists (
        select 1
        from approval_actions approval
        where approval.leave_request_id = lr.id
          and approval.approval_cycle = lr.approval_cycle
          and approval.stage = 'hr_review'
          and approval.action = 'approve'
      ) then 'director_review'
      when exists (
        select 1
        from approval_actions approval
        where approval.leave_request_id = lr.id
          and approval.approval_cycle = lr.approval_cycle
          and approval.stage = 'supervisor_review'
          and approval.action = 'approve'
      ) then 'hr_review'
      else 'supervisor_review'
    end as workflow_stage
  from leave_requests lr
  join departments d on d.code = lr.department_code
  join leave_types leave_type on leave_type.code = lr.leave_type_code
  join leave_categories category on category.code = lr.leave_category_code
  left join employees roster on roster.id = lr.employee_id
  left join users assigned on assigned.id = lr.assigned_manager_user_id
`;

function scopeClause(actor: ApprovalActor): {
  clause: string;
  parameters: Array<number | string>;
} {
  if (actor.role === "director" || actor.role === "hr_manager") {
    return { clause: "1 = 1", parameters: [] };
  }
  if (actor.role === "manager") {
    return {
      clause: "request_rows.assigned_manager_user_id = ?",
      parameters: [actor.id],
    };
  }
  return { clause: "0 = 1", parameters: [] };
}

function actionNeededClause(actor: ApprovalActor): string {
  if (actor.role === "manager") {
    return `
      request_rows.status = 'pending'
      and request_rows.workflow_stage = 'supervisor_review'
    `;
  }
  if (actor.role === "hr_manager") {
    return `
      request_rows.status = 'pending'
      and request_rows.workflow_stage = 'hr_review'
    `;
  }
  return `
    request_rows.status = 'pending'
    and (
      request_rows.workflow_stage = 'director_review'
      or (
        request_rows.workflow_stage = 'supervisor_review'
        and (
          request_rows.assigned_manager_user_id is null
          or request_rows.assigned_manager_active <> 1
          or request_rows.assigned_manager_role <> 'manager'
        )
      )
    )
  `;
}

function isAssignedManagerAvailable(row: RequestRow): boolean {
  return (
    row.assigned_manager_user_id !== null &&
    row.assigned_manager_active === 1 &&
    row.assigned_manager_role === "manager"
  );
}

function allowedActions(
  row: RequestRow,
  actor: ApprovalActor,
): ApprovalActionName[] {
  if (actor.role === "viewer") return [];

  if (row.status === "approved") {
    return actor.role === "director" ? ["cancel"] : [];
  }
  if (row.status === "rejected" || row.status === "cancelled") {
    return actor.role === "director" ? ["reopen"] : [];
  }
  if (row.workflow_stage === "director_review") {
    return actor.role === "director" ? ["approve", "reject", "cancel"] : [];
  }
  if (row.workflow_stage === "hr_review") {
    if (actor.role === "hr_manager") return ["approve", "reject"];
    return actor.role === "director" ? ["cancel"] : [];
  }
  if (
    actor.role === "manager" &&
    row.assigned_manager_user_id === actor.id &&
    row.assigned_manager_active === 1 &&
    row.assigned_manager_role === "manager"
  ) {
    return ["approve", "reject"];
  }
  if (actor.role === "director") {
    return ["cancel"];
  }
  return [];
}

function mapSummary(row: RequestRow, actor: ApprovalActor): RequestSummary {
  return {
    allowedActions: allowedActions(row, actor),
    annualLeaveDays:
      row.leave_category_code === "annual_leave" ? row.annual_leave_days : null,
    annualLeaveWarning: row.annual_leave_warning === 1,
    approvalCycle: row.approval_cycle,
    approvalMode: row.approval_mode,
    assignedManager: row.assigned_manager_user_id
      ? {
          displayName: row.assigned_manager_display_name ?? "Unknown user",
          email: row.assigned_manager_email ?? "",
          id: row.assigned_manager_user_id,
          isActive: isAssignedManagerAvailable(row),
        }
      : null,
    canAssign:
      actor.role === "director" &&
      row.status === "pending" &&
      row.workflow_stage === "supervisor_review",
    canEditDates:
      actor.role === "director" &&
      row.request_kind === "leave" &&
      (row.status === "pending" || row.status === "approved"),
    decisionState: row.decision_state,
    departmentCode: row.department_code,
    departmentName: row.department_name,
    durationMinutes: row.duration_minutes,
    employeeId: row.employee_id,
    employeeName: row.employee_name,
    endDate: row.end_date,
    endTime: row.end_time,
    id: row.id,
    leaveCategory: row.leave_category_name,
    leaveCategoryCode: row.leave_category_code,
    leaveType: row.leave_type_code,
    requestKind: row.request_kind,
    startDate: row.start_date,
    startTime: row.start_time,
    status: row.status,
    source: row.source,
    submittedAt: row.submitted_at,
    supervisorEmail: row.supervisor_email,
    version: row.version,
    workflowStage: row.workflow_stage,
  };
}

function canRead(row: RequestRow, actor: ApprovalActor): boolean {
  return (
    actor.role === "director" ||
    actor.role === "hr_manager" ||
    (actor.role === "manager" && row.assigned_manager_user_id === actor.id)
  );
}

function getRequestRow(
  database: DatabaseSync,
  requestId: string,
): RequestRow | undefined {
  return database
    .prepare(
      `
        with request_rows as (${requestProjectionSql})
        select * from request_rows where id = ?
      `,
    )
    .get(requestId) as unknown as RequestRow | undefined;
}

function loadAudit(
  database: DatabaseSync,
  requestId: string,
): RequestAuditEvent[] {
  const actions = database
    .prepare(
      `
        select
          aa.id, aa.approval_cycle, aa.stage, aa.action, aa.note, aa.created_at,
          aa.coverage_confirmed, aa.balance_verified,
          aa.actor_user_id, actor.display_name as actor_display_name,
          actor.email as actor_email, aa.target_user_id,
          target.display_name as target_display_name,
          target.email as target_email
        from approval_actions aa
        join users actor on actor.id = aa.actor_user_id
        left join users target on target.id = aa.target_user_id
        where aa.leave_request_id = ?
      `,
    )
    .all(requestId) as unknown as ApprovalActionRow[];
  const statuses = database
    .prepare(
      `
        select
          history.id, history.previous_status, history.new_status, history.note,
          history.changed_at, history.actor_user_id,
          actor.display_name as actor_display_name, actor.email as actor_email
        from leave_request_status_history history
        left join users actor on actor.id = history.actor_user_id
        where history.leave_request_id = ?
      `,
    )
    .all(requestId) as unknown as StatusHistoryRow[];
  const dateChanges = database
    .prepare(
      `
        select
          change.id, change.previous_approval_cycle,
          change.new_approval_cycle, change.previous_start_date,
          change.previous_end_date, change.new_start_date,
          change.new_end_date, change.request_status, change.note,
          change.created_at, change.actor_user_id,
          actor.display_name as actor_display_name,
          actor.email as actor_email
        from leave_request_date_changes change
        join users actor on actor.id = change.actor_user_id
        where change.leave_request_id = ?
      `,
    )
    .all(requestId) as unknown as DateChangeRow[];

  return [
    ...actions.map((action): RequestAuditEvent => ({
      action: action.action,
      actor: {
        displayName: action.actor_display_name,
        email: action.actor_email,
        id: action.actor_user_id,
      },
      approvalCycle: action.approval_cycle,
      balanceVerified:
        action.balance_verified === null ? null : action.balance_verified === 1,
      coverageConfirmed:
        action.coverage_confirmed === null
          ? null
          : action.coverage_confirmed === 1,
      id: `approval:${action.id}`,
      kind: "approval_action",
      note: action.note,
      occurredAt: action.created_at,
      stage: action.stage,
      targetUser: action.target_user_id
        ? {
            displayName: action.target_display_name,
            email: action.target_email,
            id: action.target_user_id,
          }
        : null,
    })),
    ...statuses.map((status): RequestAuditEvent => ({
      actor: {
        displayName: status.actor_display_name,
        email: status.actor_email,
        id: status.actor_user_id,
      },
      id: `status:${status.id}`,
      kind: "status_change",
      newStatus: status.new_status,
      note: status.note,
      occurredAt: status.changed_at,
      previousStatus: status.previous_status,
    })),
    ...dateChanges.map((change): RequestAuditEvent => ({
      action: "edit_dates",
      actor: {
        displayName: change.actor_display_name,
        email: change.actor_email,
        id: change.actor_user_id,
      },
      approvalCycle: change.new_approval_cycle,
      id: `date-change:${change.id}`,
      kind: "date_change",
      newEndDate: change.new_end_date,
      newStartDate: change.new_start_date,
      note: change.note,
      occurredAt: change.created_at,
      previousApprovalCycle: change.previous_approval_cycle,
      previousEndDate: change.previous_end_date,
      previousStartDate: change.previous_start_date,
      requestStatus: change.request_status,
    })),
  ].sort(
    (left, right) =>
      left.occurredAt.localeCompare(right.occurredAt) ||
      left.id.localeCompare(right.id),
  );
}

function mapDetail(
  database: DatabaseSync,
  row: RequestRow,
  actor: ApprovalActor,
): RequestDetail {
  return {
    ...mapSummary(row, actor),
    annualLeaveDates:
      row.leave_category_code === "annual_leave"
        ? (
            database
              .prepare(
                `select leave_date
                 from annual_leave_request_dates
                 where leave_request_id = ? and approval_cycle = ?
                 order by leave_date`,
              )
              .all(row.id, row.approval_cycle) as Array<{ leave_date: string }>
          ).map((date) => date.leave_date)
        : [],
    annualLeaveImpacts:
      row.leave_category_code === "annual_leave" && row.employee_id
        ? getAnnualLeaveRequestImpacts(database, {
            approvalCycle: row.approval_cycle,
            employeeId: row.employee_id,
            requestId: row.id,
            status: row.status,
          })
        : [],
    audit: loadAudit(database, row.id),
    documentUrl: row.document_url,
    employeeEmail: row.employee_email,
    externalRequestId: row.external_request_id,
    excuseBalanceImpact:
      row.request_kind === "excuse" && row.employee_id
        ? getExcuseRequestImpact(database, {
            approvalCycle: row.approval_cycle,
            employeeId: row.employee_id,
            requestId: row.id,
            status: row.status,
          })
        : null,
    notes: row.notes,
    reason: row.reason,
    replacementAvailability: row.replacement_availability,
    replacementDetails: row.replacement_details,
  };
}

export function listApprovalRequests(
  database: DatabaseSync,
  actor: ApprovalActor,
  query: RequestListQuery,
): RequestListResult;
export function listApprovalRequests(
  database: PostgresClient,
  actor: ApprovalActor,
  query: RequestListQuery,
): Promise<RequestListResult>;
export function listApprovalRequests(
  database: DatabaseSync | PostgresClient,
  actor: ApprovalActor,
  query: RequestListQuery,
): RequestListResult | Promise<RequestListResult> {
  if (isPostgresDatabase(database)) {
    return listApprovalRequestsPostgres(database, actor, query);
  }
  if (actor.role === "viewer") return { kind: "forbidden" };

  const scope = scopeClause(actor);
  const clauses = [scope.clause];
  const parameters: Array<number | string> = [...scope.parameters];

  if (query.view === "action_needed") {
    clauses.push(actionNeededClause(actor));
  }
  if (query.department) {
    clauses.push("request_rows.department_code = ?");
    parameters.push(query.department);
  }
  if (query.employeeId) {
    clauses.push("request_rows.employee_id = ?");
    parameters.push(query.employeeId);
  }
  if (query.category) {
    clauses.push("request_rows.leave_category_code = ?");
    parameters.push(query.category);
  }
  if (query.source) {
    clauses.push("request_rows.source = ?");
    parameters.push(query.source);
  }
  if (query.from) {
    clauses.push("request_rows.end_date >= ?");
    parameters.push(query.from);
  }
  if (query.to) {
    clauses.push("request_rows.start_date <= ?");
    parameters.push(query.to);
  }
  if (query.decisionState) {
    clauses.push("request_rows.decision_state = ?");
    parameters.push(query.decisionState);
  }
  if (query.status) {
    clauses.push("request_rows.status = ?");
    parameters.push(query.status);
  }
  if (query.mode) {
    clauses.push("request_rows.approval_mode = ?");
    parameters.push(query.mode);
  }
  if (query.kind) {
    clauses.push("request_rows.request_kind = ?");
    parameters.push(query.kind);
  }
  if (query.employee) {
    clauses.push(
      "lower(request_rows.employee_name) like '%' || lower(?) || '%'",
    );
    parameters.push(query.employee);
  }
  if (query.assignedToMe) {
    if (actor.role === "manager") {
      clauses.push("request_rows.assigned_manager_user_id = ?");
      parameters.push(actor.id);
    } else if (actor.role === "hr_manager") {
      clauses.push("request_rows.workflow_stage = 'hr_review'");
    } else if (actor.role === "director") {
      clauses.push("request_rows.workflow_stage = 'director_review'");
    }
  }

  const whereSql = clauses.map((clause) => `(${clause})`).join(" and ");
  const count = database
    .prepare(
      `
        with request_rows as (${requestProjectionSql})
        select count(*) as count from request_rows where ${whereSql}
      `,
    )
    .get(...parameters) as { count: number };
  const rows = database
    .prepare(
      `
        with request_rows as (${requestProjectionSql})
        select * from request_rows
        where ${whereSql}
        order by submitted_at desc, id
        limit ? offset ?
      `,
    )
    .all(...parameters, query.limit, query.offset) as unknown as RequestRow[];

  const summaryRow = database
    .prepare(
      `
        with request_rows as (${requestProjectionSql})
        select
          count(*) as total,
          coalesce(sum(case when status = 'pending' then 1 else 0 end), 0) as pending,
          coalesce(sum(case when status = 'approved' then 1 else 0 end), 0) as approved,
          coalesce(sum(case when status = 'rejected' then 1 else 0 end), 0) as rejected,
          coalesce(sum(case when status = 'cancelled' then 1 else 0 end), 0) as cancelled,
          coalesce(sum(case when decision_state = 'supervisor_approved' then 1 else 0 end), 0) as supervisor_approved,
          coalesce(sum(case when decision_state = 'hr_approved' then 1 else 0 end), 0) as hr_approved,
          coalesce(sum(case when (${actionNeededClause(actor)}) then 1 else 0 end), 0) as action_needed
        from request_rows
        where ${scope.clause}
      `,
    )
    .get(...scope.parameters) as {
    action_needed: number;
    approved: number;
    cancelled: number;
    hr_approved: number;
    pending: number;
    rejected: number;
    supervisor_approved: number;
    total: number;
  };

  return {
    kind: "ok",
    requests: rows.map((row) => mapSummary(row, actor)),
    summary: {
      actionNeeded: summaryRow.action_needed,
      approved: summaryRow.approved,
      cancelled: summaryRow.cancelled,
      hrApproved: summaryRow.hr_approved,
      managerApproved: summaryRow.supervisor_approved,
      pending: summaryRow.pending,
      rejected: summaryRow.rejected,
      supervisorApproved: summaryRow.supervisor_approved,
      total: summaryRow.total,
    },
    total: count.count,
  };
}

export function getApprovalRequestDetail(
  database: DatabaseSync,
  actor: ApprovalActor,
  requestId: string,
): RequestDetailResult;
export function getApprovalRequestDetail(
  database: PostgresClient,
  actor: ApprovalActor,
  requestId: string,
): Promise<RequestDetailResult>;
export function getApprovalRequestDetail(
  database: DatabaseSync | PostgresClient,
  actor: ApprovalActor,
  requestId: string,
): RequestDetailResult | Promise<RequestDetailResult> {
  if (isPostgresDatabase(database)) {
    return getApprovalRequestDetailPostgres(database, actor, requestId);
  }
  const row = getRequestRow(database, requestId);
  if (!row) return { kind: "not_found" };
  if (!canRead(row, actor)) return { kind: "forbidden" };
  return { kind: "ok", request: mapDetail(database, row, actor) };
}

export function updateLeaveRequestDates(
  database: DatabaseSync,
  actor: ApprovalActor,
  requestId: string,
  input: LeaveRequestDatesUpdateInput,
): LeaveRequestDatesMutationResult;
export function updateLeaveRequestDates(
  database: PostgresClient,
  actor: ApprovalActor,
  requestId: string,
  input: LeaveRequestDatesUpdateInput,
): Promise<LeaveRequestDatesMutationResult>;
export function updateLeaveRequestDates(
  database: DatabaseSync | PostgresClient,
  actor: ApprovalActor,
  requestId: string,
  input: LeaveRequestDatesUpdateInput,
): LeaveRequestDatesMutationResult | Promise<LeaveRequestDatesMutationResult> {
  if (isPostgresDatabase(database)) {
    return updateLeaveRequestDatesPostgres(database, actor, requestId, input);
  }
  if (actor.role !== "director") return { kind: "forbidden" };

  database.exec("begin immediate");
  try {
    const row = getRequestRow(database, requestId);
    if (!row) {
      database.exec("rollback");
      return { kind: "not_found" };
    }
    if (row.version !== input.version) {
      database.exec("rollback");
      return { kind: "conflict" };
    }
    if (row.request_kind !== "leave") {
      database.exec("rollback");
      return {
        kind: "invalid",
        message: "Excuse request dates cannot be edited from this action",
      };
    }
    if (row.status !== "pending" && row.status !== "approved") {
      database.exec("rollback");
      return {
        kind: "invalid",
        message: "Only pending or approved leave dates can be edited",
      };
    }
    if (row.start_date === input.startDate && row.end_date === input.endDate) {
      database.exec("rollback");
      return {
        kind: "invalid",
        message: "The revised dates must differ from the current dates",
      };
    }
    if (row.start_time !== null && input.startDate !== input.endDate) {
      database.exec("rollback");
      return {
        kind: "invalid",
        message: "A timed leave request must remain on one date",
      };
    }

    const isAnnualLeave = row.leave_category_code === "annual_leave";
    if (isAnnualLeave && !row.employee_id) {
      database.exec("rollback");
      return { kind: "annual_leave_employee_required" };
    }
    const snapshot = isAnnualLeave
      ? calculateAnnualLeaveSnapshot(database, {
          departmentCode: row.department_code,
          employeeId: row.employee_id!,
          endDate: input.endDate,
          startDate: input.startDate,
        })
      : null;
    if (snapshot?.kind === "annual_schedule_required") {
      database.exec("rollback");
      return { kind: "annual_schedule_required" };
    }
    if (snapshot?.kind === "annual_no_chargeable_days") {
      database.exec("rollback");
      return { kind: "annual_no_chargeable_days" };
    }

    const newCycle = row.approval_cycle + 1;
    if (isAnnualLeave && row.status === "approved") {
      creditAnnualLeaveRequest(database, {
        actorUserId: actor.id,
        approvalCycle: row.approval_cycle,
        note: input.note,
        requestId,
      });
    }

    const updated = database
      .prepare(
        `
          update leave_requests
          set start_date = ?, end_date = ?, approval_cycle = ?,
            approval_mode = 'supervisor_then_director',
            version = version + 1
          where id = ? and version = ?
        `,
      )
      .run(input.startDate, input.endDate, newCycle, requestId, input.version);
    if (updated.changes !== 1) {
      database.exec("rollback");
      return { kind: "conflict" };
    }

    if (snapshot?.kind === "ok") {
      insertAnnualLeaveSnapshot(database, {
        approvalCycle: newCycle,
        dates: snapshot.dates,
        employeeId: row.employee_id!,
        requestId,
      });
      const accounting =
        row.status === "approved"
          ? debitAnnualLeaveRequest(database, {
              actorUserId: actor.id,
              approvalCycle: newCycle,
              employeeId: row.employee_id!,
              note: input.note,
              requestId,
            })
          : validateAnnualLeaveRequestDebit(database, {
              approvalCycle: newCycle,
              employeeId: row.employee_id!,
              requestId,
            });
      if (accounting.kind !== "ok") {
        database.exec("rollback");
        return accounting;
      }
    }

    database
      .prepare(
        `
          insert into leave_request_date_changes (
            id, leave_request_id, previous_approval_cycle,
            new_approval_cycle, previous_start_date, previous_end_date,
            new_start_date, new_end_date, request_status, actor_user_id, note
          ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        randomUUID(),
        requestId,
        row.approval_cycle,
        newCycle,
        row.start_date,
        row.end_date,
        input.startDate,
        input.endDate,
        row.status,
        actor.id,
        input.note,
      );

    database.exec("commit");
    const refreshed = getRequestRow(database, requestId);
    if (!refreshed) throw new Error("Updated request could not be read back");
    return {
      kind: "ok",
      request: mapDetail(database, refreshed, actor),
    };
  } catch (error) {
    try {
      database.exec("rollback");
    } catch {
      // The transaction may already have been rolled back above.
    }
    throw error;
  }
}

function actionStage(
  row: RequestRow,
  actor: ApprovalActor,
  action: ApprovalActionName,
): Exclude<WorkflowStage, "complete"> {
  if (action === "reopen") return "director_review";
  if (actor.role === "director") return "director_review";
  if (actor.role === "hr_manager") return "hr_review";
  return "supervisor_review";
}

function resolveReopenAssignment(
  database: DatabaseSync,
  row: RequestRow,
): string | null {
  const manager = row.supervisor_email
    ? (database
        .prepare(
          `
            select id from users
            where lower(email) = lower(trim(?))
              and role = 'manager' and is_active = 1
          `,
        )
        .get(row.supervisor_email) as { id: string } | undefined)
    : undefined;
  if (manager) return manager.id;
  const departmentManager = database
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
    .get(row.department_code) as { id: string } | undefined;
  if (departmentManager) return departmentManager.id;
  return row.assigned_manager_user_id &&
    row.assigned_manager_active === 1 &&
    row.assigned_manager_role === "manager"
    ? row.assigned_manager_user_id
    : null;
}

export function performApprovalAction(
  database: DatabaseSync,
  actor: ApprovalActor,
  requestId: string,
  input: ApprovalActionInput,
): ApprovalMutationResult;
export function performApprovalAction(
  database: PostgresClient,
  actor: ApprovalActor,
  requestId: string,
  input: ApprovalActionInput,
): Promise<ApprovalMutationResult>;
export function performApprovalAction(
  database: DatabaseSync | PostgresClient,
  actor: ApprovalActor,
  requestId: string,
  input: ApprovalActionInput,
): ApprovalMutationResult | Promise<ApprovalMutationResult> {
  if (isPostgresDatabase(database)) {
    return performApprovalActionPostgres(database, actor, requestId, input);
  }
  database.exec("begin immediate");
  try {
    const row = getRequestRow(database, requestId);
    if (!row) {
      database.exec("rollback");
      return { kind: "not_found" };
    }
    if (!canRead(row, actor)) {
      database.exec("rollback");
      return { kind: "forbidden" };
    }
    if (row.version !== input.version) {
      database.exec("rollback");
      return { kind: "conflict" };
    }
    if (
      actor.role === "manager" &&
      ((input.action !== "approve" && input.action !== "reject") ||
        row.workflow_stage !== "supervisor_review")
    ) {
      database.exec("rollback");
      return { kind: "forbidden" };
    }
    if (
      actor.role === "hr_manager" &&
      ((input.action !== "approve" && input.action !== "reject") ||
        row.workflow_stage !== "hr_review")
    ) {
      database.exec("rollback");
      return { kind: "forbidden" };
    }
    if (
      actor.role === "director" &&
      (input.action === "approve" || input.action === "reject") &&
      row.workflow_stage !== "director_review"
    ) {
      database.exec("rollback");
      return { kind: "forbidden" };
    }
    if (
      actor.role === "viewer" ||
      (actor.role !== "manager" &&
        actor.role !== "hr_manager" &&
        actor.role !== "director")
    ) {
      database.exec("rollback");
      return { kind: "forbidden" };
    }
    if (!allowedActions(row, actor).includes(input.action)) {
      database.exec("rollback");
      return {
        kind: "invalid",
        message: "This action is not available for the current workflow stage",
      };
    }

    const note = input.note?.trim() || null;
    const isSupervisorApproval =
      actor.role === "manager" &&
      row.workflow_stage === "supervisor_review" &&
      input.action === "approve";
    const isHrApproval =
      actor.role === "hr_manager" &&
      row.workflow_stage === "hr_review" &&
      input.action === "approve";
    if (isSupervisorApproval && input.coverageConfirmed !== true) {
      database.exec("rollback");
      return {
        kind: "invalid",
        message: "Confirm department coverage before supervisor approval",
      };
    }
    if (isHrApproval && input.balanceVerified !== true) {
      database.exec("rollback");
      return {
        kind: "invalid",
        message: "Confirm the employee balance check before HR approval",
      };
    }
    if (input.coverageConfirmed !== undefined && !isSupervisorApproval) {
      database.exec("rollback");
      return {
        kind: "invalid",
        message: "Coverage confirmation is only valid for supervisor approval",
      };
    }
    if (input.balanceVerified !== undefined && !isHrApproval) {
      database.exec("rollback");
      return {
        kind: "invalid",
        message: "Balance verification is only valid for HR approval",
      };
    }
    if (
      [
        "reject",
        "cancel",
        "reopen",
        "override_approve",
        "override_reject",
      ].includes(input.action) &&
      !note
    ) {
      database.exec("rollback");
      return { kind: "invalid", message: "A note is required for this action" };
    }

    let newStatus = row.status;
    let newCycle = row.approval_cycle;
    let newApprovalMode = row.approval_mode;
    let assignedManagerUserId = row.assigned_manager_user_id;

    if (input.action === "approve") {
      newStatus =
        row.workflow_stage === "director_review" ? "approved" : "pending";
    } else if (
      input.action === "reject" ||
      input.action === "override_reject"
    ) {
      newStatus = "rejected";
    } else if (input.action === "override_approve") {
      newStatus = "approved";
    } else if (input.action === "cancel") {
      newStatus = "cancelled";
    } else if (input.action === "reopen") {
      newStatus = "pending";
      newCycle += 1;
      newApprovalMode = "supervisor_then_director";
      assignedManagerUserId = resolveReopenAssignment(database, row);
    }

    const isAnnualLeave = row.leave_category_code === "annual_leave";
    const isExcuse = row.request_kind === "excuse";
    const isFinalAnnualApproval =
      isAnnualLeave && row.status === "pending" && newStatus === "approved";
    const isFinalExcuseApproval =
      isExcuse && row.status === "pending" && newStatus === "approved";
    if (isHrApproval && isAnnualLeave && !row.employee_id) {
      database.exec("rollback");
      return { kind: "annual_leave_employee_required" };
    }
    if (isHrApproval && isAnnualLeave) {
      const validation = validateAnnualLeaveRequestDebit(database, {
        approvalCycle: row.approval_cycle,
        employeeId: row.employee_id!,
        requestId,
      });
      if (validation.kind === "insufficient_annual_leave") {
        database.exec("rollback");
        return validation;
      }
      if (validation.kind === "annual_leave_overlap") {
        database.exec("rollback");
        return validation;
      }
      if (validation.kind === "annual_no_chargeable_days") {
        database.exec("rollback");
        return row.department_code === "doctors"
          ? { kind: "annual_schedule_required" }
          : {
              kind: "invalid",
              message: "Annual leave has no chargeable working days",
            };
      }
    }
    if (isHrApproval && isExcuse) {
      const validation = validateExcuseRequestDebit(database, {
        approvalCycle: row.approval_cycle,
        employeeId: row.employee_id,
        requestId,
      });
      if (validation.kind !== "ok") {
        database.exec("rollback");
        return validation;
      }
    }
    if (isFinalAnnualApproval && !row.employee_id) {
      database.exec("rollback");
      return { kind: "annual_leave_employee_required" };
    }
    if (isFinalAnnualApproval) {
      const debit = debitAnnualLeaveRequest(database, {
        actorUserId: actor.id,
        approvalCycle: row.approval_cycle,
        employeeId: row.employee_id!,
        note,
        requestId,
      });
      if (debit.kind === "insufficient_annual_leave") {
        database.exec("rollback");
        return debit;
      }
      if (debit.kind === "annual_leave_overlap") {
        database.exec("rollback");
        return debit;
      }
      if (debit.kind === "annual_no_chargeable_days") {
        database.exec("rollback");
        if (row.department_code === "doctors") {
          return { kind: "annual_schedule_required" };
        }
        return {
          kind: "invalid",
          message: "Annual leave has no chargeable working days",
        };
      }
    }
    if (isFinalExcuseApproval && !row.employee_id) {
      database.exec("rollback");
      return { kind: "excuse_employee_required" };
    }
    if (isFinalExcuseApproval) {
      const debit = debitExcuseRequest(database, {
        actorUserId: actor.id,
        approvalCycle: row.approval_cycle,
        employeeId: row.employee_id!,
        note,
        requestId,
      });
      if (debit.kind === "insufficient_excuse_balance") {
        database.exec("rollback");
        return debit;
      }
      if (debit.kind === "excuse_employee_required") {
        database.exec("rollback");
        return debit;
      }
    }
    if (
      isAnnualLeave &&
      row.employee_id !== null &&
      row.status === "approved" &&
      newStatus === "cancelled"
    ) {
      creditAnnualLeaveRequest(database, {
        actorUserId: actor.id,
        approvalCycle: row.approval_cycle,
        note: note!,
        requestId,
      });
    }
    if (isExcuse && row.status === "approved" && newStatus === "cancelled") {
      creditExcuseRequest(database, {
        actorUserId: actor.id,
        approvalCycle: row.approval_cycle,
        note: note!,
        requestId,
      });
    }
    if (isAnnualLeave && input.action === "reopen") {
      copyAnnualLeaveSnapshotCycle(database, {
        fromCycle: row.approval_cycle,
        requestId,
        toCycle: newCycle,
      });
    }
    if (isExcuse && input.action === "reopen") {
      copyExcuseRequestSnapshotCycle(database, {
        fromCycle: row.approval_cycle,
        requestId,
        toCycle: newCycle,
      });
    }

    const updated = database
      .prepare(
        `
          update leave_requests
          set status = ?, approval_cycle = ?, version = version + 1,
            approval_mode = ?, assigned_manager_user_id = ?
          where id = ? and version = ?
        `,
      )
      .run(
        newStatus,
        newCycle,
        newApprovalMode,
        assignedManagerUserId,
        requestId,
        input.version,
      );
    if (updated.changes !== 1) {
      database.exec("rollback");
      return { kind: "conflict" };
    }

    database
      .prepare(
        `
          insert into approval_actions (
            leave_request_id, approval_cycle, stage, action, actor_user_id, note,
            coverage_confirmed, balance_verified
          ) values (?, ?, ?, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        requestId,
        newCycle,
        actionStage(row, actor, input.action),
        input.action,
        actor.id,
        note,
        isSupervisorApproval ? 1 : null,
        isHrApproval ? 1 : null,
      );

    if (newStatus !== row.status) {
      database
        .prepare(
          `
            insert into leave_request_status_history (
              leave_request_id, previous_status, new_status, actor_type,
              actor_user_id, note
            ) values (?, ?, ?, 'hr_user', ?, ?)
          `,
        )
        .run(requestId, row.status, newStatus, actor.id, note);
    }

    database.exec("commit");
    const refreshed = getRequestRow(database, requestId);
    if (!refreshed) throw new Error("Updated request could not be read back");
    return {
      kind: "ok",
      request: mapDetail(database, refreshed, actor),
    };
  } catch (error) {
    try {
      database.exec("rollback");
    } catch {
      // The transaction may already have been rolled back above.
    }
    throw error;
  }
}

export function assignApprovalRequest(
  database: DatabaseSync,
  actor: ApprovalActor,
  requestId: string,
  input: RequestAssignmentInput,
): ApprovalMutationResult;
export function assignApprovalRequest(
  database: PostgresClient,
  actor: ApprovalActor,
  requestId: string,
  input: RequestAssignmentInput,
): Promise<ApprovalMutationResult>;
export function assignApprovalRequest(
  database: DatabaseSync | PostgresClient,
  actor: ApprovalActor,
  requestId: string,
  input: RequestAssignmentInput,
): ApprovalMutationResult | Promise<ApprovalMutationResult> {
  if (isPostgresDatabase(database)) {
    return assignApprovalRequestPostgres(database, actor, requestId, input);
  }
  if (actor.role !== "director") return { kind: "forbidden" };

  database.exec("begin immediate");
  try {
    const row = getRequestRow(database, requestId);
    if (!row) {
      database.exec("rollback");
      return { kind: "not_found" };
    }
    if (row.version !== input.version) {
      database.exec("rollback");
      return { kind: "conflict" };
    }
    if (
      row.status !== "pending" ||
      row.workflow_stage !== "supervisor_review"
    ) {
      database.exec("rollback");
      return {
        kind: "invalid",
        message:
          "Only requests awaiting direct supervisor review can be assigned",
      };
    }
    if (row.assigned_manager_user_id === input.managerUserId) {
      database.exec("rollback");
      return {
        kind: "invalid",
        message: input.managerUserId
          ? "This request is already assigned to that manager"
          : "This request is already unassigned",
      };
    }

    if (input.managerUserId) {
      const manager = database
        .prepare(
          "select id from users where id = ? and role = 'manager' and is_active = 1",
        )
        .get(input.managerUserId) as { id: string } | undefined;
      if (!manager) {
        database.exec("rollback");
        return { kind: "invalid", message: "Select an active manager" };
      }
    }

    const updated = database
      .prepare(
        `
          update leave_requests
          set assigned_manager_user_id = ?, version = version + 1
          where id = ? and version = ?
        `,
      )
      .run(input.managerUserId, requestId, input.version);
    if (updated.changes !== 1) {
      database.exec("rollback");
      return { kind: "conflict" };
    }

    database
      .prepare(
        `
          insert into approval_actions (
            leave_request_id, approval_cycle, stage, action, actor_user_id,
            target_user_id
          ) values (?, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        requestId,
        row.approval_cycle,
        row.workflow_stage,
        input.managerUserId ? "assign" : "unassign",
        actor.id,
        input.managerUserId ?? row.assigned_manager_user_id,
      );

    database.exec("commit");
    const refreshed = getRequestRow(database, requestId);
    if (!refreshed) throw new Error("Assigned request could not be read back");
    return {
      kind: "ok",
      request: mapDetail(database, refreshed, actor),
    };
  } catch (error) {
    try {
      database.exec("rollback");
    } catch {
      // The transaction may already have been rolled back above.
    }
    throw error;
  }
}

export function getWorkflowSettings(database: DatabaseSync): WorkflowSettings;
export function getWorkflowSettings(
  database: PostgresClient,
): Promise<WorkflowSettings>;
export function getWorkflowSettings(
  database: DatabaseSync | PostgresClient,
): WorkflowSettings | Promise<WorkflowSettings> {
  if (isPostgresDatabase(database)) {
    return getWorkflowSettingsPostgres(database);
  }
  const row = database
    .prepare(
      `
        select preferences.approval_mode, preferences.updated_at,
          preferences.updated_by_user_id,
          updater.display_name as updated_by_display_name,
          updater.email as updated_by_email
        from workflow_preferences preferences
        left join users updater on updater.id = preferences.updated_by_user_id
        where preferences.id = 1
      `,
    )
    .get() as unknown as WorkflowRow | undefined;
  if (!row) throw new Error("Workflow preferences are not configured");
  return {
    approvalMode: row.approval_mode,
    updatedAt: row.updated_at,
    updatedBy: row.updated_by_user_id
      ? {
          displayName: row.updated_by_display_name ?? "Unknown user",
          email: row.updated_by_email ?? "",
          id: row.updated_by_user_id,
        }
      : null,
  };
}

export function updateWorkflowSettings(
  database: DatabaseSync,
  actor: ApprovalActor,
  input: WorkflowSettingsUpdate,
): WorkflowSettings;
export function updateWorkflowSettings(
  database: PostgresClient,
  actor: ApprovalActor,
  input: WorkflowSettingsUpdate,
): Promise<WorkflowSettings>;
export function updateWorkflowSettings(
  database: DatabaseSync | PostgresClient,
  actor: ApprovalActor,
  input: WorkflowSettingsUpdate,
): WorkflowSettings | Promise<WorkflowSettings> {
  if (isPostgresDatabase(database)) {
    return updateWorkflowSettingsPostgres(database, actor, input);
  }
  if (actor.role !== "director") {
    throw new Error("Only directors can update workflow settings");
  }
  database
    .prepare(
      `
        update workflow_preferences
        set approval_mode = ?, updated_by_user_id = ?
        where id = 1
      `,
    )
    .run(input.approvalMode, actor.id);
  return getWorkflowSettings(database);
}
