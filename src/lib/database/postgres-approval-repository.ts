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
import { serviceRequestImpacts } from "@/lib/database/service-leave-repository";
import { isServiceLeaveEnabled } from "@/lib/config/service-leave";
import { readBatch } from "@/lib/database/read-batch";
import {
  loadRequestReviewHolds,
  loadRequestReviewAudit,
} from "@/lib/database/request-review-repository";
import { isRequestQueueToolsEnabled } from "@/lib/config/request-queue-tools";
import type { RequestReviewHold } from "@/lib/domain/request-review";
import type { EmployeeRequestExport } from "@/lib/domain/employee-request-export";
import type { ApprovalMode } from "@/lib/domain/leave-request";
import type {
  PostgresClient,
  PostgresTransaction,
} from "@/lib/database/postgres";
import type {
  RequestDetailResult,
  RequestListResult,
} from "@/lib/database/approval-repository";
import {
  copyAnnualLeaveSnapshotCyclePostgres,
  calculateAnnualLeaveSnapshotPostgres,
  creditAnnualLeaveRequestPostgres,
  debitAnnualLeaveRequestPostgres,
  getAnnualLeaveRequestImpactsPostgres,
  insertAnnualLeaveSnapshotPostgres,
  lockAnnualLeaveAccountYearsPostgres,
  validateAnnualLeaveRequestDebitPostgres,
} from "@/lib/database/postgres-annual-leave-repository";
import {
  copyExcuseRequestSnapshotCyclePostgres,
  creditExcuseRequestPostgres,
  debitExcuseRequestPostgres,
  getExcuseRequestImpactPostgres,
  validateExcuseRequestDebitPostgres,
} from "@/lib/database/postgres-excuse-balance-repository";

type Sql = PostgresClient | PostgresTransaction;
type RequestStatus = "pending" | "approved" | "rejected" | "cancelled";

interface RequestRow {
  reviewLater?: RequestReviewHold | null;
  annual_leave_days: number;
  annual_leave_warning: boolean;
  approval_cycle: number;
  approval_mode: ApprovalMode;
  assigned_manager_active: boolean | null;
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
  end_date: Date | string;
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
  start_date: Date | string;
  start_time: string | null;
  status: RequestStatus;
  source: string;
  submitted_at: Date | string;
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
  balance_verified: boolean | null;
  coverage_confirmed: boolean | null;
  created_at: Date | string;
  id: number | string;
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
  changed_at: Date | string;
  id: number | string;
  new_status: RequestStatus;
  note: string | null;
  previous_status: RequestStatus | null;
}

interface DateChangeRow {
  actor_display_name: string | null;
  actor_email: string | null;
  actor_user_id: string;
  created_at: Date | string;
  id: string;
  new_approval_cycle: number;
  new_end_date: Date | string;
  new_start_date: Date | string;
  note: string;
  previous_approval_cycle: number;
  previous_end_date: Date | string;
  previous_start_date: Date | string;
  request_status: RequestStatus;
}

interface WorkflowRow {
  approval_mode: ApprovalMode;
  updated_at: Date | string;
  updated_by_display_name: string | null;
  updated_by_email: string | null;
  updated_by_user_id: string | null;
}

function asIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function asDate(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString().slice(0, 10)
    : value.slice(0, 10);
}

function asTime(value: string | null): string | null {
  return value ? value.slice(0, 5) : null;
}

/**
 * Keep the workflow-stage calculation in one query so queue reads, detail
 * reads, optimistic updates, and email-outbox triggers all observe the same
 * durable approval action records.
 */
async function selectRequestRows(
  sql: Sql,
  requestId: string | null = null,
  employeeId: string | null = null,
): Promise<RequestRow[]> {
  const rowsRead = sql<RequestRow[]>`
    select
      lr.id,
      lr.external_request_id,
      lr.employee_id,
      coalesce(roster.display_name, lr.employee_name) as employee_name,
      lr.employee_email,
      lr.department_code,
      department.name as department_name,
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
        select count(*)::integer
        from public.annual_leave_request_dates annual_date
        where annual_date.leave_request_id = lr.id
          and annual_date.approval_cycle = lr.approval_cycle
      ) else 0 end as annual_leave_days,
      case when lr.status = 'pending'
        and lr.leave_category_code = 'annual_leave'
        and exists (
          select 1
          from public.annual_leave_request_dates annual_date
          where annual_date.leave_request_id = lr.id
            and annual_date.approval_cycle = lr.approval_cycle
          group by annual_date.leave_year
          having count(*) >
            coalesce((
              select account.entitlement_days
              from public.annual_leave_accounts account
              where account.employee_id = lr.employee_id
                and account.leave_year = annual_date.leave_year
            ), 21)
            + coalesce((
              select sum(ledger.days_delta)
              from public.annual_leave_ledger ledger
              where ledger.employee_id = lr.employee_id
                and ledger.leave_year = annual_date.leave_year
            ), 0)
        ) then true else false end as annual_leave_warning,
      case
        when lr.status = 'approved'
          and lr.approval_mode = 'supervisor_then_director'
          then 'director_approved'
        when lr.status = 'approved' then 'approved'
        when lr.status = 'rejected' then 'rejected'
        when lr.status = 'cancelled' then 'cancelled'
        when exists (
          select 1
          from public.approval_actions approval
          where approval.leave_request_id = lr.id
            and approval.approval_cycle = lr.approval_cycle
            and approval.stage = 'hr_review'
            and approval.action = 'approve'
        ) then 'hr_approved'
        when exists (
          select 1
          from public.approval_actions approval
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
          from public.approval_actions approval
          where approval.leave_request_id = lr.id
            and approval.approval_cycle = lr.approval_cycle
            and approval.stage = 'hr_review'
            and approval.action = 'approve'
        ) then 'director_review'
        when exists (
          select 1
          from public.approval_actions approval
          where approval.leave_request_id = lr.id
            and approval.approval_cycle = lr.approval_cycle
            and approval.stage = 'supervisor_review'
            and approval.action = 'approve'
        ) then 'hr_review'
        else 'supervisor_review'
      end as workflow_stage
    from public.leave_requests lr
    join public.departments department on department.code = lr.department_code
    join public.leave_types leave_type on leave_type.code = lr.leave_type_code
    join public.leave_categories category
      on category.code = lr.leave_category_code
    left join public.employees roster on roster.id = lr.employee_id
    left join public.users assigned on assigned.id = lr.assigned_manager_user_id
    where (${requestId}::text is null or lr.id = ${requestId})
      and (${employeeId}::text is null or lr.employee_id = ${employeeId})
  `;
  const [rows, holds] = await readBatch([
    () => rowsRead,
    () => loadRequestReviewHolds(sql, requestId),
  ]);
  return rows.map((row) => ({
    ...row,
    reviewLater: holds.get(row.id) ?? null,
  }));
}

function isAssignedManagerAvailable(row: RequestRow): boolean {
  return (
    row.assigned_manager_user_id !== null &&
    row.assigned_manager_active === true &&
    row.assigned_manager_role === "manager"
  );
}

function allowedActions(
  row: RequestRow,
  actor: ApprovalActor,
): ApprovalActionName[] {
  if (actor.role === "viewer") return [];
  if (row.reviewLater) return actor.role === "director" ? ["cancel"] : [];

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
    row.assigned_manager_active === true &&
    row.assigned_manager_role === "manager"
  ) {
    return ["approve", "reject"];
  }
  if (actor.role === "director") {
    return ["cancel"];
  }
  return [];
}

function canRead(row: RequestRow, actor: ApprovalActor): boolean {
  return (
    actor.role === "director" ||
    actor.role === "hr_manager" ||
    (actor.role === "manager" && row.assigned_manager_user_id === actor.id)
  );
}

function isInScope(row: RequestRow, actor: ApprovalActor): boolean {
  return canRead(row, actor);
}

function isActionNeeded(row: RequestRow, actor: ApprovalActor): boolean {
  if (row.reviewLater) return false;
  if (row.status !== "pending") return false;
  if (actor.role === "manager") {
    return row.workflow_stage === "supervisor_review";
  }
  if (actor.role === "hr_manager") return row.workflow_stage === "hr_review";
  if (actor.role !== "director") return false;
  return (
    row.workflow_stage === "director_review" ||
    (row.workflow_stage === "supervisor_review" &&
      !isAssignedManagerAvailable(row))
  );
}

function mapSummary(row: RequestRow, actor: ApprovalActor): RequestSummary {
  return {
    ...(isRequestQueueToolsEnabled()
      ? { reviewLater: row.reviewLater ?? null }
      : {}),
    allowedActions: allowedActions(row, actor),
    annualLeaveDays:
      row.leave_category_code === "annual_leave"
        ? Number(row.annual_leave_days)
        : null,
    annualLeaveWarning: row.annual_leave_warning,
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
    endDate: asDate(row.end_date),
    endTime: asTime(row.end_time),
    id: row.id,
    leaveCategory: row.leave_category_name,
    leaveCategoryCode: row.leave_category_code,
    leaveType: row.leave_type_code,
    requestKind: row.request_kind,
    startDate: asDate(row.start_date),
    startTime: asTime(row.start_time),
    status: row.status,
    source: row.source,
    submittedAt: asIso(row.submitted_at),
    supervisorEmail: row.supervisor_email,
    version: row.version,
    workflowStage: row.workflow_stage,
  };
}

/** Complete employee history, independent of queue filters and page limits. */
export async function getEmployeeRequestExportPostgres(
  sql: PostgresClient,
  actor: ApprovalActor,
  employeeId: string,
): Promise<EmployeeRequestExport | null> {
  if (actor.role !== "director" && actor.role !== "hr_manager") {
    throw new Error("Employee exports require Director or HR Manager access.");
  }
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const [employee] = await tx<EmployeeRequestExport["employee"][]>`
      select e.id, e.display_name as "displayName", e.email,
        d.name as "departmentName", e.is_active as "isActive"
      from public.employees e
      join public.departments d on d.code = e.department_code
      where e.id = ${employeeId}
    `;
    if (!employee) return null;
    const rows = await selectRequestRows(tx, null, employeeId);
    const requests = rows
      .map((row) => ({
        ...mapSummary(row, actor),
        externalRequestId: row.external_request_id,
        employeeEmail: row.employee_email,
        reason: row.reason,
        notes: row.notes,
      }))
      .sort(
        (a, b) =>
          b.startDate.localeCompare(a.startDate) || a.id.localeCompare(b.id),
      );
    return { employee, requests };
  });
}

async function loadAudit(
  sql: Sql,
  requestId: string,
): Promise<RequestAuditEvent[]> {
  const actionsRead = sql<ApprovalActionRow[]>`
    select
      action.id, action.approval_cycle, action.stage, action.action,
      action.note, action.created_at, action.actor_user_id,
      action.coverage_confirmed, action.balance_verified,
      actor.display_name as actor_display_name,
      actor.email as actor_email, action.target_user_id,
      target.display_name as target_display_name,
      target.email as target_email
    from public.approval_actions action
    join public.users actor on actor.id = action.actor_user_id
    left join public.users target on target.id = action.target_user_id
    where action.leave_request_id = ${requestId}
  `;
  const statusesRead = sql<StatusHistoryRow[]>`
    select
      history.id, history.previous_status, history.new_status, history.note,
      history.changed_at, history.actor_user_id,
      actor.display_name as actor_display_name,
      actor.email as actor_email
    from public.leave_request_status_history history
    left join public.users actor on actor.id = history.actor_user_id
    where history.leave_request_id = ${requestId}
  `;
  const dateChangesRead = sql<DateChangeRow[]>`
    select
      date_change.id, date_change.previous_approval_cycle,
      date_change.new_approval_cycle, date_change.previous_start_date,
      date_change.previous_end_date, date_change.new_start_date,
      date_change.new_end_date, date_change.request_status, date_change.note,
      date_change.created_at, date_change.actor_user_id,
      actor.display_name as actor_display_name,
      actor.email as actor_email
    from public.leave_request_date_changes date_change
    join public.users actor on actor.id = date_change.actor_user_id
    where date_change.leave_request_id = ${requestId}
  `;

  const [actions, statuses, dateChanges, reviewAudit] = await readBatch([
    () => actionsRead,
    () => statusesRead,
    () => dateChangesRead,
    () => loadRequestReviewAudit(sql, requestId),
  ]);
  return [
    ...reviewAudit,
    ...actions.map((action): RequestAuditEvent => ({
      action: action.action,
      actor: {
        displayName: action.actor_display_name,
        email: action.actor_email,
        id: action.actor_user_id,
      },
      approvalCycle: action.approval_cycle,
      balanceVerified: action.balance_verified,
      coverageConfirmed: action.coverage_confirmed,
      id: `approval:${action.id}`,
      kind: "approval_action",
      note: action.note,
      occurredAt: asIso(action.created_at),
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
      occurredAt: asIso(status.changed_at),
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
      newEndDate: asDate(change.new_end_date),
      newStartDate: asDate(change.new_start_date),
      note: change.note,
      occurredAt: asIso(change.created_at),
      previousApprovalCycle: change.previous_approval_cycle,
      previousEndDate: asDate(change.previous_end_date),
      previousStartDate: asDate(change.previous_start_date),
      requestStatus: change.request_status,
    })),
  ].sort(
    (left, right) =>
      left.occurredAt.localeCompare(right.occurredAt) ||
      left.id.localeCompare(right.id),
  );
}

async function mapDetail(
  sql: Sql,
  row: RequestRow,
  actor: ApprovalActor,
): Promise<RequestDetail> {
  const [annualLeaveDates, annualLeaveImpacts, audit, excuseBalanceImpact] =
    await readBatch([
      () =>
        row.leave_category_code === "annual_leave"
          ? sql<Array<{ leave_date: Date | string }>>`
          select leave_date
          from public.annual_leave_request_dates
          where leave_request_id = ${row.id}
            and approval_cycle = ${row.approval_cycle}
          order by leave_date
        `
          : Promise.resolve([]),
      () =>
        row.leave_category_code === "annual_leave" && row.employee_id
          ? getAnnualLeaveRequestImpactsPostgres(sql, {
              approvalCycle: row.approval_cycle,
              employeeId: row.employee_id,
              requestId: row.id,
              status: row.status,
            })
          : Promise.resolve([]),
      () => loadAudit(sql, row.id),
      () =>
        row.request_kind === "excuse" && row.employee_id
          ? getExcuseRequestImpactPostgres(sql, {
              approvalCycle: row.approval_cycle,
              employeeId: row.employee_id,
              requestId: row.id,
              status: row.status,
            })
          : Promise.resolve(null),
    ]);
  return {
    ...mapSummary(row, actor),
    annualLeaveWarning:
      row.status === "pending" &&
      annualLeaveImpacts.some((impact) => impact.insufficient),
    annualLeaveDates: annualLeaveDates.map((date) => asDate(date.leave_date)),
    annualLeaveImpacts,
    audit,
    documentUrl: row.document_url,
    employeeEmail: row.employee_email,
    externalRequestId: row.external_request_id,
    excuseBalanceImpact,
    notes: row.notes,
    reason: row.reason,
    replacementAvailability: row.replacement_availability,
    replacementDetails: row.replacement_details,
  };
}

function summarize(
  rows: RequestRow[],
  actor: ApprovalActor,
): RequestQueueSummary {
  const scoped = rows.filter((row) => isInScope(row, actor));
  return {
    ...(isRequestQueueToolsEnabled()
      ? { reviewLater: scoped.filter((row) => row.reviewLater).length }
      : {}),
    actionNeeded: scoped.filter((row) => isActionNeeded(row, actor)).length,
    approved: scoped.filter((row) => row.status === "approved").length,
    cancelled: scoped.filter((row) => row.status === "cancelled").length,
    hrApproved: scoped.filter((row) => row.decision_state === "hr_approved")
      .length,
    managerApproved: scoped.filter(
      (row) => row.decision_state === "supervisor_approved",
    ).length,
    pending: scoped.filter((row) => row.status === "pending").length,
    rejected: scoped.filter((row) => row.status === "rejected").length,
    supervisorApproved: scoped.filter(
      (row) => row.decision_state === "supervisor_approved",
    ).length,
    total: scoped.length,
  };
}

export async function listApprovalRequestsPostgres(
  sql: PostgresClient,
  actor: ApprovalActor,
  query: RequestListQuery,
): Promise<RequestListResult> {
  if (actor.role === "viewer") return { kind: "forbidden" };

  const [selectedRows, serviceProfiles] = await readBatch([
    () => selectRequestRows(sql),
    () =>
      isServiceLeaveEnabled()
        ? sql<
            Array<{ employee_id: string }>
          >`select employee_id from public.employee_leave_profiles`
        : Promise.resolve([]),
  ]);
  const allRows = selectedRows.filter((row) => isInScope(row, actor));
  const filtered = allRows.filter((row) => {
    if (isRequestQueueToolsEnabled()) {
      if (query.view === "review_later" ? !row.reviewLater : row.reviewLater)
        return false;
    } else if (query.view === "review_later") return false;
    if (query.view === "action_needed" && !isActionNeeded(row, actor)) {
      return false;
    }
    if (query.department && row.department_code !== query.department) {
      return false;
    }
    if (query.employeeId && row.employee_id !== query.employeeId) return false;
    if (query.category && row.leave_category_code !== query.category) {
      return false;
    }
    if (query.source && row.source !== query.source) return false;
    if (query.from && asDate(row.end_date) < query.from) return false;
    if (query.to && asDate(row.start_date) > query.to) return false;
    if (query.decisionState && row.decision_state !== query.decisionState) {
      return false;
    }
    if (query.status && row.status !== query.status) return false;
    if (query.mode && row.approval_mode !== query.mode) return false;
    if (query.kind && row.request_kind !== query.kind) return false;
    if (
      query.employee &&
      !row.employee_name.toLowerCase().includes(query.employee.toLowerCase())
    ) {
      return false;
    }
    if (query.assignedToMe) {
      if (
        actor.role === "manager" &&
        row.assigned_manager_user_id !== actor.id
      ) {
        return false;
      }
      if (actor.role === "hr_manager" && row.workflow_stage !== "hr_review") {
        return false;
      }
      if (
        actor.role === "director" &&
        row.workflow_stage !== "director_review"
      ) {
        return false;
      }
    }
    return true;
  });
  filtered.sort(
    (left, right) =>
      asIso(right.submitted_at).localeCompare(asIso(left.submitted_at)) ||
      left.id.localeCompare(right.id),
  );

  const pageRows = filtered.slice(query.offset, query.offset + query.limit);
  const serviceEmployeeIds = new Set(serviceProfiles.map((r) => r.employee_id));
  for (const row of pageRows) {
    if (
      row.employee_id &&
      serviceEmployeeIds.has(row.employee_id) &&
      row.leave_category_code === "annual_leave" &&
      row.status === "pending"
    ) {
      const impacts = await serviceRequestImpacts(sql, {
        employeeId: row.employee_id,
        requestId: row.id,
        approvalCycle: row.approval_cycle,
        status: row.status,
      });
      if (impacts)
        row.annual_leave_warning = impacts.some((p) => p.insufficient);
    }
  }
  return {
    kind: "ok",
    requests: pageRows.map((row) => mapSummary(row, actor)),
    summary: summarize(allRows, actor),
    total: filtered.length,
  };
}

export async function getApprovalRequestDetailPostgres(
  sql: PostgresClient,
  actor: ApprovalActor,
  requestId: string,
): Promise<RequestDetailResult> {
  const row = (await selectRequestRows(sql, requestId))[0];
  if (!row) return { kind: "not_found" };
  if (!canRead(row, actor)) return { kind: "forbidden" };
  return { kind: "ok", request: await mapDetail(sql, row, actor) };
}

class LeaveDatesTransactionAbort extends Error {
  constructor(
    readonly result: Exclude<LeaveRequestDatesMutationResult, { kind: "ok" }>,
  ) {
    super("Leave request date correction was rejected");
  }
}

export async function updateLeaveRequestDatesPostgres(
  sql: PostgresClient,
  actor: ApprovalActor,
  requestId: string,
  input: LeaveRequestDatesUpdateInput,
): Promise<LeaveRequestDatesMutationResult> {
  if (actor.role !== "director") return { kind: "forbidden" };

  try {
    return await sql.begin(async (transaction) => {
      const locked = await transaction<Array<{ id: string }>>`
        select id from public.leave_requests
        where id = ${requestId}
        for update
      `;
      if (!locked[0]) return { kind: "not_found" } as const;

      const row = (await selectRequestRows(transaction, requestId))[0];
      if (!row) return { kind: "not_found" } as const;
      if (row.version !== input.version) return { kind: "conflict" } as const;
      if (row.request_kind !== "leave") {
        return {
          kind: "invalid",
          message: "Excuse request dates cannot be edited from this action",
        } as const;
      }
      if (row.status !== "pending" && row.status !== "approved") {
        return {
          kind: "invalid",
          message: "Only pending or approved leave dates can be edited",
        } as const;
      }
      if (
        asDate(row.start_date) === input.startDate &&
        asDate(row.end_date) === input.endDate
      ) {
        return {
          kind: "invalid",
          message: "The revised dates must differ from the current dates",
        } as const;
      }
      if (row.start_time !== null && input.startDate !== input.endDate) {
        return {
          kind: "invalid",
          message: "A timed leave request must remain on one date",
        } as const;
      }

      const isAnnualLeave = row.leave_category_code === "annual_leave";
      if (isAnnualLeave && !row.employee_id) {
        return { kind: "annual_leave_employee_required" } as const;
      }
      const snapshot = isAnnualLeave
        ? await calculateAnnualLeaveSnapshotPostgres(transaction, {
            departmentCode: row.department_code,
            employeeId: row.employee_id!,
            endDate: input.endDate,
            startDate: input.startDate,
          })
        : null;
      if (snapshot?.kind === "annual_schedule_required") {
        return { kind: "annual_schedule_required" } as const;
      }
      if (snapshot?.kind === "annual_no_chargeable_days") {
        return { kind: "annual_no_chargeable_days" } as const;
      }

      const newCycle = row.approval_cycle + 1;
      if (snapshot?.kind === "ok") {
        const oldDebitYears =
          row.status === "approved"
            ? await transaction<Array<{ leave_year: number }>>`
                select leave_year
                from public.annual_leave_ledger
                where leave_request_id = ${requestId}
                  and approval_cycle = ${row.approval_cycle}
                  and entry_type = 'request_debit'
              `
            : [];
        await lockAnnualLeaveAccountYearsPostgres(
          transaction,
          row.employee_id!,
          [
            ...oldDebitYears.map((entry) => Number(entry.leave_year)),
            ...snapshot.dates.map((date) => date.year),
          ],
        );
      }

      if (isAnnualLeave && row.status === "approved") {
        await creditAnnualLeaveRequestPostgres(transaction, {
          actorUserId: actor.id,
          approvalCycle: row.approval_cycle,
          note: input.note,
          requestId,
        });
      }

      const updated = await transaction<Array<{ id: string }>>`
        update public.leave_requests
        set start_date = ${input.startDate}::date,
          end_date = ${input.endDate}::date,
          approval_cycle = ${newCycle},
          approval_mode = 'supervisor_then_director',
          version = version + 1
        where id = ${requestId} and version = ${input.version}
        returning id
      `;
      if (updated.length !== 1) {
        throw new Error("Leave request changed after it was locked");
      }

      // Changing dates starts another approval cycle, but must not silently
      // restore a request that the director deliberately put aside.
      if (row.reviewLater) {
        await transaction`
          update public.request_review_holds set approval_cycle = ${newCycle}
          where request_id = ${requestId} and approval_cycle = ${row.approval_cycle}
        `;
      }

      if (snapshot?.kind === "ok") {
        await insertAnnualLeaveSnapshotPostgres(transaction, {
          approvalCycle: newCycle,
          dates: snapshot.dates,
          employeeId: row.employee_id!,
          requestId,
        });
        const accounting =
          row.status === "approved"
            ? await debitAnnualLeaveRequestPostgres(transaction, {
                actorUserId: actor.id,
                approvalCycle: newCycle,
                employeeId: row.employee_id!,
                note: input.note,
                requestId,
              })
            : await validateAnnualLeaveRequestDebitPostgres(transaction, {
                approvalCycle: newCycle,
                employeeId: row.employee_id!,
                requestId,
              });
        if (accounting.kind !== "ok") {
          throw new LeaveDatesTransactionAbort(accounting);
        }
      }

      await transaction`
        insert into public.leave_request_date_changes (
          leave_request_id, previous_approval_cycle, new_approval_cycle,
          previous_start_date, previous_end_date, new_start_date,
          new_end_date, request_status, actor_user_id, note
        ) values (
          ${requestId}, ${row.approval_cycle}, ${newCycle},
          ${asDate(row.start_date)}::date, ${asDate(row.end_date)}::date,
          ${input.startDate}::date, ${input.endDate}::date, ${row.status},
          ${actor.id}, ${input.note}
        )
      `;

      const refreshed = (await selectRequestRows(transaction, requestId))[0];
      if (!refreshed) throw new Error("Updated request could not be read back");
      return {
        kind: "ok",
        request: await mapDetail(transaction, refreshed, actor),
      } as const;
    });
  } catch (error) {
    if (error instanceof LeaveDatesTransactionAbort) return error.result;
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

async function resolveReopenAssignment(
  sql: PostgresTransaction,
  row: RequestRow,
): Promise<string | null> {
  const managers = row.supervisor_email
    ? await sql<Array<{ id: string }>>`
        select id from public.users
        where lower(email) = lower(trim(${row.supervisor_email}))
          and role = 'manager' and is_active = true
        limit 1
      `
    : [];
  if (managers[0]) return managers[0].id;
  const departmentManagers = await sql<Array<{ id: string }>>`
    select manager.id
    from public.department_manager_assignments assignment
    join public.users manager on manager.id = assignment.manager_user_id
    where assignment.department_code = ${row.department_code}
      and manager.role = 'manager' and manager.is_active = true
    limit 1
  `;
  if (departmentManagers[0]) return departmentManagers[0].id;
  return isAssignedManagerAvailable(row) ? row.assigned_manager_user_id : null;
}

export async function performApprovalActionPostgres(
  sql: PostgresClient,
  actor: ApprovalActor,
  requestId: string,
  input: ApprovalActionInput,
): Promise<ApprovalMutationResult> {
  return sql.begin(async (transaction) => {
    const locked = await transaction<Array<{ id: string }>>`
      select id from public.leave_requests
      where id = ${requestId}
      for update
    `;
    if (!locked[0]) return { kind: "not_found" } as const;

    const row = (await selectRequestRows(transaction, requestId))[0];
    if (!row) return { kind: "not_found" } as const;
    if (!canRead(row, actor)) return { kind: "forbidden" } as const;
    if (row.version !== input.version) return { kind: "conflict" } as const;

    if (
      actor.role === "manager" &&
      ((input.action !== "approve" && input.action !== "reject") ||
        row.workflow_stage !== "supervisor_review")
    ) {
      return { kind: "forbidden" } as const;
    }
    if (
      actor.role === "hr_manager" &&
      ((input.action !== "approve" && input.action !== "reject") ||
        row.workflow_stage !== "hr_review")
    ) {
      return { kind: "forbidden" } as const;
    }
    if (
      actor.role === "director" &&
      (input.action === "approve" || input.action === "reject") &&
      row.workflow_stage !== "director_review"
    ) {
      return { kind: "forbidden" } as const;
    }
    if (!allowedActions(row, actor).includes(input.action)) {
      return {
        kind: "invalid",
        message: "This action is not available for the current workflow stage",
      } as const;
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
      return {
        kind: "invalid",
        message: "Confirm department coverage before supervisor approval",
      } as const;
    }
    if (isHrApproval && input.balanceVerified !== true) {
      return {
        kind: "invalid",
        message: "Confirm the employee balance check before HR approval",
      } as const;
    }
    if (input.coverageConfirmed !== undefined && !isSupervisorApproval) {
      return {
        kind: "invalid",
        message: "Coverage confirmation is only valid for supervisor approval",
      } as const;
    }
    if (input.balanceVerified !== undefined && !isHrApproval) {
      return {
        kind: "invalid",
        message: "Balance verification is only valid for HR approval",
      } as const;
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
      return {
        kind: "invalid",
        message: "A note is required for this action",
      } as const;
    }

    let newStatus = row.status;
    let newCycle = row.approval_cycle;
    let newApprovalMode: ApprovalMode = row.approval_mode;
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
      assignedManagerUserId = await resolveReopenAssignment(transaction, row);
    }

    const isAnnualLeave = row.leave_category_code === "annual_leave";
    const isExcuse = row.request_kind === "excuse";
    const isFinalAnnualApproval =
      isAnnualLeave && row.status === "pending" && newStatus === "approved";
    const isFinalExcuseApproval =
      isExcuse && row.status === "pending" && newStatus === "approved";
    if (isHrApproval && isAnnualLeave && !row.employee_id) {
      return { kind: "annual_leave_employee_required" } as const;
    }
    if (isHrApproval && isAnnualLeave) {
      const validation = await validateAnnualLeaveRequestDebitPostgres(
        transaction,
        {
          approvalCycle: row.approval_cycle,
          employeeId: row.employee_id!,
          requestId,
        },
      );
      if (validation.kind === "insufficient_annual_leave") return validation;
      if (validation.kind === "annual_leave_overlap") return validation;
      if (validation.kind === "annual_no_chargeable_days") {
        return row.department_code === "doctors"
          ? ({ kind: "annual_schedule_required" } as const)
          : ({
              kind: "invalid",
              message: "Annual leave has no chargeable working days",
            } as const);
      }
    }
    if (isHrApproval && isExcuse) {
      const validation = await validateExcuseRequestDebitPostgres(transaction, {
        approvalCycle: row.approval_cycle,
        employeeId: row.employee_id,
        requestId,
      });
      if (validation.kind !== "ok") return validation;
    }
    if (isFinalAnnualApproval && !row.employee_id) {
      return { kind: "annual_leave_employee_required" } as const;
    }
    if (isFinalAnnualApproval) {
      const debit = await debitAnnualLeaveRequestPostgres(transaction, {
        actorUserId: actor.id,
        approvalCycle: row.approval_cycle,
        employeeId: row.employee_id!,
        note,
        requestId,
      });
      if (debit.kind === "insufficient_annual_leave") return debit;
      if (debit.kind === "annual_leave_overlap") return debit;
      if (debit.kind === "annual_no_chargeable_days") {
        if (row.department_code === "doctors") {
          return { kind: "annual_schedule_required" } as const;
        }
        return {
          kind: "invalid",
          message: "Annual leave has no chargeable working days",
        } as const;
      }
    }
    if (isFinalExcuseApproval && !row.employee_id) {
      return { kind: "excuse_employee_required" } as const;
    }
    if (isFinalExcuseApproval) {
      const debit = await debitExcuseRequestPostgres(transaction, {
        actorUserId: actor.id,
        approvalCycle: row.approval_cycle,
        employeeId: row.employee_id!,
        note,
        requestId,
      });
      if (debit.kind !== "ok") return debit;
    }
    if (
      isAnnualLeave &&
      row.employee_id !== null &&
      row.status === "approved" &&
      newStatus === "cancelled"
    ) {
      await creditAnnualLeaveRequestPostgres(transaction, {
        actorUserId: actor.id,
        approvalCycle: row.approval_cycle,
        note: note!,
        requestId,
      });
    }
    if (isExcuse && row.status === "approved" && newStatus === "cancelled") {
      await creditExcuseRequestPostgres(transaction, {
        actorUserId: actor.id,
        approvalCycle: row.approval_cycle,
        note: note!,
        requestId,
      });
    }
    if (isAnnualLeave && input.action === "reopen") {
      await copyAnnualLeaveSnapshotCyclePostgres(transaction, {
        fromCycle: row.approval_cycle,
        requestId,
        toCycle: newCycle,
      });
    }
    if (isExcuse && input.action === "reopen") {
      await copyExcuseRequestSnapshotCyclePostgres(transaction, {
        fromCycle: row.approval_cycle,
        requestId,
        toCycle: newCycle,
      });
    }

    const updated = await transaction<Array<{ id: string }>>`
      update public.leave_requests
      set status = ${newStatus}, approval_cycle = ${newCycle},
        version = version + 1,
        approval_mode = ${newApprovalMode},
        assigned_manager_user_id = ${assignedManagerUserId}
      where id = ${requestId} and version = ${input.version}
      returning id
    `;
    if (updated.length !== 1) {
      // The request row is already locked and its version was checked before
      // any annual-leave ledger write. Throw so an invariant failure rolls the
      // complete status, balance, ledger, and audit transaction back.
      throw new Error("Approval request changed after it was locked");
    }

    await transaction`
      insert into public.approval_actions (
        leave_request_id, approval_cycle, stage, action, actor_user_id, note,
        coverage_confirmed, balance_verified
      ) values (
        ${requestId}, ${newCycle}, ${actionStage(row, actor, input.action)},
        ${input.action}, ${actor.id}, ${note},
        ${isSupervisorApproval ? true : null}, ${isHrApproval ? true : null}
      )
    `;

    if (newStatus !== row.status) {
      await transaction`
        insert into public.leave_request_status_history (
          leave_request_id, previous_status, new_status, actor_type,
          actor_user_id, note
        ) values (
          ${requestId}, ${row.status}, ${newStatus}, 'hr_user', ${actor.id},
          ${note}
        )
      `;
    }

    const refreshed = (await selectRequestRows(transaction, requestId))[0];
    if (!refreshed) throw new Error("Updated request could not be read back");
    return {
      kind: "ok",
      request: await mapDetail(transaction, refreshed, actor),
    } as const;
  });
}

export async function assignApprovalRequestPostgres(
  sql: PostgresClient,
  actor: ApprovalActor,
  requestId: string,
  input: RequestAssignmentInput,
): Promise<ApprovalMutationResult> {
  if (actor.role !== "director") return { kind: "forbidden" };

  return sql.begin(async (transaction) => {
    const locked = await transaction<Array<{ id: string }>>`
      select id from public.leave_requests
      where id = ${requestId}
      for update
    `;
    if (!locked[0]) return { kind: "not_found" } as const;

    const row = (await selectRequestRows(transaction, requestId))[0];
    if (!row) return { kind: "not_found" } as const;
    if (row.version !== input.version) return { kind: "conflict" } as const;
    if (
      row.status !== "pending" ||
      row.workflow_stage !== "supervisor_review"
    ) {
      return {
        kind: "invalid",
        message:
          "Only requests awaiting direct supervisor review can be assigned",
      } as const;
    }
    if (row.assigned_manager_user_id === input.managerUserId) {
      return {
        kind: "invalid",
        message: input.managerUserId
          ? "This request is already assigned to that manager"
          : "This request is already unassigned",
      } as const;
    }

    if (input.managerUserId) {
      const managers = await transaction<Array<{ id: string }>>`
        select id from public.users
        where id = ${input.managerUserId}
          and role = 'manager' and is_active = true
        limit 1
      `;
      if (!managers[0]) {
        return {
          kind: "invalid",
          message: "Select an active manager",
        } as const;
      }
    }

    const updated = await transaction<Array<{ id: string }>>`
      update public.leave_requests
      set assigned_manager_user_id = ${input.managerUserId},
        version = version + 1
      where id = ${requestId} and version = ${input.version}
      returning id
    `;
    if (updated.length !== 1) return { kind: "conflict" } as const;

    await transaction`
      insert into public.approval_actions (
        leave_request_id, approval_cycle, stage, action, actor_user_id,
        target_user_id
      ) values (
        ${requestId}, ${row.approval_cycle}, ${row.workflow_stage},
        ${input.managerUserId ? "assign" : "unassign"}, ${actor.id},
        ${input.managerUserId ?? row.assigned_manager_user_id}
      )
    `;

    const refreshed = (await selectRequestRows(transaction, requestId))[0];
    if (!refreshed) throw new Error("Assigned request could not be read back");
    return {
      kind: "ok",
      request: await mapDetail(transaction, refreshed, actor),
    } as const;
  });
}

export async function getWorkflowSettingsPostgres(
  sql: PostgresClient,
): Promise<WorkflowSettings> {
  const rows = await sql<WorkflowRow[]>`
    select preferences.approval_mode, preferences.updated_at,
      preferences.updated_by_user_id,
      updater.display_name as updated_by_display_name,
      updater.email as updated_by_email
    from public.workflow_preferences preferences
    left join public.users updater on updater.id = preferences.updated_by_user_id
    where preferences.id = 1
    limit 1
  `;
  const row = rows[0];
  if (!row) throw new Error("Workflow preferences are not configured");
  return {
    approvalMode: row.approval_mode,
    updatedAt: asIso(row.updated_at),
    updatedBy: row.updated_by_user_id
      ? {
          displayName: row.updated_by_display_name ?? "Unknown user",
          email: row.updated_by_email ?? "",
          id: row.updated_by_user_id,
        }
      : null,
  };
}

export async function updateWorkflowSettingsPostgres(
  sql: PostgresClient,
  actor: ApprovalActor,
  input: WorkflowSettingsUpdate,
): Promise<WorkflowSettings> {
  if (actor.role !== "director") {
    throw new Error("Only directors can update workflow settings");
  }
  await sql`
    update public.workflow_preferences
    set approval_mode = ${input.approvalMode}, updated_by_user_id = ${actor.id}
    where id = 1
  `;
  return getWorkflowSettingsPostgres(sql);
}
