import type { AnnualLeaveImpact } from "@/lib/domain/annual-leave";
import type { ExcuseBalanceImpact } from "@/lib/domain/excuse-balance";

export type UserRole = "viewer" | "manager" | "hr_manager" | "director";

export type ApprovalMode = "manager_one_step" | "supervisor_then_director";

export type ApprovalStatus = "pending" | "approved" | "rejected" | "cancelled";

export type RequestKind = "leave" | "excuse";

export type ReplacementAvailability = "yes" | "no" | "other";

export type DecisionState =
  | "awaiting_decision"
  | "awaiting_manager"
  | "manager_approved"
  | "awaiting_supervisor"
  | "supervisor_approved"
  | "hr_approved"
  | "approved"
  | "director_approved"
  | "rejected"
  | "cancelled";

export type WorkflowStage =
  | "awaiting_decision"
  | "awaiting_manager"
  | "awaiting_supervisor"
  | "awaiting_hr"
  | "awaiting_director"
  | "unassigned"
  | "completed";

export type RequestAction =
  | "approve"
  | "reject"
  | "cancel"
  | "reopen"
  | "override_approve"
  | "override_reject";

export interface AuthenticatedUser {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  mustChangePassword: boolean;
}

export interface SessionInfo {
  user: AuthenticatedUser;
  expiresAt: string | null;
}

export interface RequestActor {
  id: string | null;
  name: string;
  email: string | null;
  role: UserRole | "system" | "unknown";
}

export interface RequestAuditEntry {
  id: string;
  action: string;
  stage: string;
  note: string | null;
  cycle: number | null;
  createdAt: string;
  actor: RequestActor;
  balanceVerified: boolean | null;
  coverageConfirmed: boolean | null;
  newEndDate: string | null;
  newStartDate: string | null;
  previousEndDate: string | null;
  previousStartDate: string | null;
  target: RequestActor | null;
}

export interface RequestSummary {
  reviewLater?: import("./request-review").RequestReviewHold | null;
  id: string;
  externalRequestId: string | null;
  employeeId: string | null;
  employeeName: string;
  departmentCode: string;
  departmentName: string;
  leaveType: string;
  leaveCategory: string | null;
  leaveCategoryCode: string;
  startDate: string;
  endDate: string;
  startTime: string | null;
  endTime: string | null;
  status: ApprovalStatus;
  approvalMode: ApprovalMode;
  workflowStage: WorkflowStage;
  approvalCycle: number;
  version: number;
  submittedAt: string;
  source: string;
  assignedManager: AuthenticatedUser | null;
  supervisorEmail: string | null;
  allowedActions: RequestAction[];
  canAssign: boolean;
  canEditDates: boolean;
  decisionState: DecisionState;
  requestKind: RequestKind;
  annualLeaveDays: number | null;
  annualLeaveWarning: boolean;
}

export interface RequestDetail extends RequestSummary {
  annualLeaveDates: string[];
  excuseBalanceImpact: ExcuseBalanceImpact | null;
  employeeEmail: string;
  reason: string;
  notes: string;
  documentUrl: string | null;
  replacementAvailability: ReplacementAvailability | null;
  replacementDetails: string | null;
  annualLeaveImpacts: AnnualLeaveImpact[];
  audit: RequestAuditEntry[];
}

export interface DepartmentOption {
  code: string;
  name: string;
}

export interface ManagerOption {
  id: string;
  name: string;
  email: string;
}

export interface RequestListPayload {
  items: RequestSummary[];
  total: number;
  departments: DepartmentOption[];
  summary: RequestQueueSummary;
}

export interface RequestQueueSummary {
  reviewLater?: number;
  actionNeeded: number;
  approved: number;
  cancelled: number;
  hrApproved: number;
  /** @deprecated Use supervisorApproved. */
  managerApproved: number;
  pending: number;
  rejected: number;
  supervisorApproved: number;
  total: number;
}

export interface RequestDetailPayload {
  request: RequestDetail;
  managers: ManagerOption[];
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function first(record: UnknownRecord, ...keys: string[]): unknown {
  for (const key of keys) {
    if (record[key] !== undefined) {
      return record[key];
    }
  }
  return undefined;
}

function textValue(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function nullableText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberValue(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function nullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function boolValue(value: unknown): boolean {
  return value === true || value === 1 || value === "true";
}

function nullableBoolean(value: unknown): boolean | null {
  if (value === true || value === 1 || value === "true") return true;
  if (value === false || value === 0 || value === "false") return false;
  return null;
}

function parseRole(value: unknown): UserRole {
  return value === "director" || value === "manager" || value === "hr_manager"
    ? value
    : "viewer";
}

function parseMode(value: unknown): ApprovalMode {
  return value === "supervisor_then_director" ||
    value === "supervisor-then-director" ||
    value === "two_stage"
    ? "supervisor_then_director"
    : "manager_one_step";
}

function parseStatus(value: unknown): ApprovalStatus {
  if (value === "approved" || value === "rejected" || value === "cancelled") {
    return value;
  }
  return "pending";
}

function parseRequestKind(value: unknown): RequestKind {
  if (value === "leave" || value === "excuse") return value;
  return "leave";
}

function parseReplacementAvailability(
  value: unknown,
): ReplacementAvailability | null {
  return value === "yes" || value === "no" || value === "other" ? value : null;
}

function parseDecisionState(
  value: unknown,
  status: ApprovalStatus,
  mode: ApprovalMode,
  stage: WorkflowStage,
): DecisionState {
  const supported = new Set<DecisionState>([
    "awaiting_decision",
    "awaiting_manager",
    "manager_approved",
    "awaiting_supervisor",
    "supervisor_approved",
    "hr_approved",
    "approved",
    "director_approved",
    "rejected",
    "cancelled",
  ]);
  if (typeof value === "string" && supported.has(value as DecisionState)) {
    return value as DecisionState;
  }
  if (status === "approved") {
    return mode === "supervisor_then_director"
      ? "director_approved"
      : "approved";
  }
  if (status === "rejected" || status === "cancelled") return status;
  if (stage === "awaiting_director") return "hr_approved";
  if (stage === "awaiting_hr") return "supervisor_approved";
  if (stage === "awaiting_supervisor") return "awaiting_supervisor";
  return mode === "supervisor_then_director"
    ? "awaiting_supervisor"
    : "awaiting_decision";
}

function parseStage(value: unknown, status: ApprovalStatus): WorkflowStage {
  if (status !== "pending") {
    return "completed";
  }
  if (
    value === "awaiting_manager" ||
    value === "awaiting_supervisor" ||
    value === "supervisor_review"
  ) {
    return "awaiting_supervisor";
  }
  if (value === "awaiting_hr" || value === "hr_review") {
    return "awaiting_hr";
  }
  if (value === "awaiting_director" || value === "director_review") {
    return "awaiting_director";
  }
  if (value === "unassigned") {
    return "unassigned";
  }
  return "awaiting_decision";
}

function parseUser(value: unknown): AuthenticatedUser | null {
  const record = asRecord(value);
  if (!record) {
    return null;
  }
  const id = textValue(first(record, "id", "userId", "user_id"));
  const email = textValue(first(record, "email"));
  if (!id || !email) {
    return null;
  }
  return {
    id,
    name:
      textValue(first(record, "name", "displayName", "display_name")) || email,
    email,
    role: parseRole(first(record, "role")),
    mustChangePassword: boolValue(
      first(record, "mustChangePassword", "must_change_password"),
    ),
  };
}

export function parseSessionPayload(payload: unknown): SessionInfo | null {
  const root = asRecord(payload);
  if (!root) {
    return null;
  }
  const data = asRecord(root.data) ?? root;
  const session = asRecord(data.session) ?? data;
  const user = parseUser(session.user ?? data.user);
  if (!user) {
    return null;
  }
  return {
    user,
    expiresAt: nullableText(first(session, "expiresAt", "expires_at")),
  };
}

function parseManager(value: unknown): ManagerOption | null {
  const user = parseUser(value);
  return user ? { id: user.id, name: user.name, email: user.email } : null;
}

function parseActions(value: unknown): RequestAction[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const supported = new Set<RequestAction>([
    "approve",
    "reject",
    "cancel",
    "reopen",
    "override_approve",
    "override_reject",
  ]);
  return value.filter(
    (item): item is RequestAction =>
      typeof item === "string" && supported.has(item as RequestAction),
  );
}

function parseSummary(value: unknown): RequestSummary | null {
  const record = asRecord(value);
  if (!record) {
    return null;
  }
  const id = textValue(first(record, "id", "requestId", "request_id"));
  if (!id) {
    return null;
  }
  const status = parseStatus(first(record, "status"));
  const approvalMode = parseMode(
    first(record, "approvalMode", "approval_mode"),
  );
  const assignedValue = first(
    record,
    "assignedManager",
    "assigned_manager",
    "assignee",
  );
  const assignedRecord = asRecord(assignedValue);
  const assignedManager = parseUser(assignedValue);
  const parsedStage = parseStage(
    first(record, "workflowStage", "workflow_stage", "stage"),
    status,
  );
  const startTime = nullableText(first(record, "startTime", "start_time"));
  const assignmentUnavailable =
    parsedStage === "awaiting_supervisor" &&
    (!assignedManager ||
      first(assignedRecord ?? {}, "isActive", "is_active") === false);
  const workflowStage = assignmentUnavailable ? "unassigned" : parsedStage;
  const reviewLater = asRecord(record.reviewLater);
  return {
    reviewLater: reviewLater
      ? {
          since: textValue(reviewLater.since),
          note: textValue(reviewLater.note),
        }
      : null,
    id,
    externalRequestId: nullableText(
      first(record, "externalRequestId", "external_request_id"),
    ),
    employeeId: nullableText(first(record, "employeeId", "employee_id")),
    employeeName:
      textValue(first(record, "employeeName", "employee_name")) || "Unknown",
    departmentCode: textValue(
      first(record, "departmentCode", "department_code"),
      "unknown",
    ),
    departmentName:
      textValue(first(record, "departmentName", "department_name")) ||
      textValue(first(record, "departmentCode", "department_code"), "Unknown"),
    leaveType: textValue(first(record, "leaveType", "leave_type")) || "Leave",
    leaveCategory: nullableText(
      first(record, "leaveCategory", "leave_category"),
    ),
    leaveCategoryCode: textValue(
      first(record, "leaveCategoryCode", "leave_category_code"),
      "other",
    ),
    startDate: textValue(first(record, "startDate", "start_date")),
    endDate: textValue(first(record, "endDate", "end_date")),
    startTime,
    endTime: nullableText(first(record, "endTime", "end_time")),
    status,
    approvalMode,
    workflowStage,
    decisionState: parseDecisionState(
      first(record, "decisionState", "decision_state"),
      status,
      approvalMode,
      workflowStage,
    ),
    approvalCycle: numberValue(
      first(record, "approvalCycle", "approval_cycle"),
      1,
    ),
    version: numberValue(first(record, "version"), 1),
    submittedAt: textValue(
      first(record, "submittedAt", "submitted_at", "createdAt", "created_at"),
    ),
    source: textValue(first(record, "source"), "unknown"),
    assignedManager,
    supervisorEmail: nullableText(
      first(record, "supervisorEmail", "supervisor_email"),
    ),
    allowedActions: parseActions(
      first(record, "allowedActions", "allowed_actions"),
    ),
    canAssign: boolValue(first(record, "canAssign", "can_assign")),
    canEditDates: boolValue(first(record, "canEditDates", "can_edit_dates")),
    requestKind: parseRequestKind(first(record, "requestKind", "request_kind")),
    annualLeaveDays: nullableNumber(
      first(record, "annualLeaveDays", "annual_leave_days"),
    ),
    annualLeaveWarning: boolValue(
      first(record, "annualLeaveWarning", "annual_leave_warning"),
    ),
  };
}

function parseAnnualLeaveImpact(value: unknown): AnnualLeaveImpact | null {
  const record = asRecord(value);
  if (!record) return null;
  const year = numberValue(first(record, "year"), 0);
  if (!Number.isInteger(year) || year < 1900 || year > 9999) return null;
  return {
    year,
    chargeDays: numberValue(first(record, "chargeDays", "charge_days"), 0),
    ...(typeof record.periodLabel === "string"
      ? { periodLabel: record.periodLabel }
      : {}),
    ...(typeof record.policyMessage === "string"
      ? { policyMessage: record.policyMessage }
      : {}),
    entitlementDays: numberValue(
      first(record, "entitlementDays", "entitlement_days"),
      0,
    ),
    adjustmentDays: numberValue(
      first(record, "adjustmentDays", "adjustment_days"),
      0,
    ),
    usedDays: numberValue(first(record, "usedDays", "used_days"), 0),
    pendingDays: numberValue(first(record, "pendingDays", "pending_days"), 0),
    availableDays: numberValue(
      first(record, "availableDays", "available_days"),
      0,
    ),
    availableAfterApproval: numberValue(
      first(
        record,
        "availableAfterApproval",
        "available_after_approval",
        "projectedRemainingDays",
        "projected_remaining_days",
      ),
      0,
    ),
    insufficient: boolValue(first(record, "insufficient")),
  };
}

function parseExcuseBalanceImpact(value: unknown): ExcuseBalanceImpact | null {
  const record = asRecord(value);
  if (!record) return null;
  const month = textValue(first(record, "month"));
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/u.test(month)) return null;
  return {
    adjustmentMinutes: numberValue(
      first(record, "adjustmentMinutes", "adjustment_minutes"),
      0,
    ),
    availableAfterApproval: numberValue(
      first(record, "availableAfterApproval", "available_after_approval"),
      0,
    ),
    availableMinutes: numberValue(
      first(record, "availableMinutes", "available_minutes"),
      0,
    ),
    entitlementMinutes: numberValue(
      first(record, "entitlementMinutes", "entitlement_minutes"),
      0,
    ),
    insufficient: boolValue(first(record, "insufficient")),
    month,
    pendingMinutes: numberValue(
      first(record, "pendingMinutes", "pending_minutes"),
      0,
    ),
    requestedMinutes: numberValue(
      first(record, "requestedMinutes", "requested_minutes"),
      0,
    ),
    usedMinutes: numberValue(first(record, "usedMinutes", "used_minutes"), 0),
  };
}

function parseActor(value: unknown): RequestActor {
  const record = asRecord(value);
  if (!record) {
    return {
      id: null,
      name: "System",
      email: null,
      role: "system",
    };
  }
  const rawRole = first(record, "role");
  const name = textValue(
    first(record, "name", "displayName", "display_name"),
    "System",
  );
  return {
    id: nullableText(first(record, "id", "userId", "user_id")),
    name,
    email: nullableText(first(record, "email")),
    role:
      rawRole === "system"
        ? "system"
        : rawRole === "viewer" ||
            rawRole === "manager" ||
            rawRole === "hr_manager" ||
            rawRole === "director"
          ? rawRole
          : name === "System"
            ? "system"
            : "unknown",
  };
}

function parseAuditEntry(
  value: unknown,
  index: number,
): RequestAuditEntry | null {
  const record = asRecord(value);
  if (!record) {
    return null;
  }
  const kind = textValue(first(record, "kind"));
  const newStatus = nullableText(first(record, "newStatus", "new_status"));
  return {
    id:
      textValue(first(record, "id")) ||
      `${textValue(first(record, "createdAt", "created_at"))}-${index}`,
    action:
      textValue(first(record, "action", "event")) ||
      (kind === "status_change" && newStatus
        ? `status_${newStatus}`
        : "updated"),
    stage: textValue(first(record, "stage"), kind || "request"),
    note: nullableText(first(record, "note")),
    cycle:
      typeof first(record, "cycle", "approvalCycle", "approval_cycle") ===
      "number"
        ? numberValue(
            first(record, "cycle", "approvalCycle", "approval_cycle"),
            1,
          )
        : null,
    createdAt: textValue(
      first(record, "createdAt", "created_at", "occurredAt", "occurred_at"),
    ),
    actor: parseActor(first(record, "actor", "user")),
    balanceVerified: nullableBoolean(
      first(record, "balanceVerified", "balance_verified"),
    ),
    coverageConfirmed: nullableBoolean(
      first(record, "coverageConfirmed", "coverage_confirmed"),
    ),
    newEndDate: nullableText(first(record, "newEndDate", "new_end_date")),
    newStartDate: nullableText(first(record, "newStartDate", "new_start_date")),
    previousEndDate: nullableText(
      first(record, "previousEndDate", "previous_end_date"),
    ),
    previousStartDate: nullableText(
      first(record, "previousStartDate", "previous_start_date"),
    ),
    target: asRecord(first(record, "targetUser", "target_user"))
      ? parseActor(first(record, "targetUser", "target_user"))
      : null,
  };
}

function parseDetail(value: unknown): RequestDetail | null {
  const summary = parseSummary(value);
  const record = asRecord(value);
  if (!summary || !record) {
    return null;
  }
  const rawAudit = first(record, "audit", "timeline", "approvalActions");
  const audit = Array.isArray(rawAudit)
    ? rawAudit
        .map((item, index) => parseAuditEntry(item, index))
        .filter((item): item is RequestAuditEntry => item !== null)
    : [];
  const rawAnnualLeaveImpacts = first(
    record,
    "annualLeaveImpacts",
    "annual_leave_impacts",
  );
  const annualLeaveImpacts = Array.isArray(rawAnnualLeaveImpacts)
    ? rawAnnualLeaveImpacts
        .map(parseAnnualLeaveImpact)
        .filter((impact): impact is AnnualLeaveImpact => impact !== null)
    : [];
  const rawAnnualLeaveDates = first(
    record,
    "annualLeaveDates",
    "annual_leave_dates",
  );
  const annualLeaveDates = Array.isArray(rawAnnualLeaveDates)
    ? rawAnnualLeaveDates
        .map((date) => textValue(date))
        .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date))
    : [];
  return {
    ...summary,
    annualLeaveDates,
    excuseBalanceImpact: parseExcuseBalanceImpact(
      first(record, "excuseBalanceImpact", "excuse_balance_impact"),
    ),
    employeeEmail: textValue(first(record, "employeeEmail", "employee_email")),
    reason: textValue(first(record, "reason")),
    notes: textValue(first(record, "notes")),
    documentUrl: nullableText(first(record, "documentUrl", "document_url")),
    replacementAvailability: parseReplacementAvailability(
      first(record, "replacementAvailability", "replacement_availability"),
    ),
    replacementDetails: nullableText(
      first(record, "replacementDetails", "replacement_details"),
    ),
    annualLeaveImpacts,
    audit,
  };
}

export function parseRequestListPayload(payload: unknown): RequestListPayload {
  const outer = asRecord(payload);
  const root = asRecord(outer?.data) ?? outer;
  const rawItems = Array.isArray(payload)
    ? payload
    : root && Array.isArray(first(root, "items", "requests"))
      ? (first(root, "items", "requests") as unknown[])
      : [];
  const items = rawItems
    .map(parseSummary)
    .filter((item): item is RequestSummary => item !== null);
  const rawDepartments = root
    ? first(root, "departments", "departmentOptions")
    : undefined;
  const departments = Array.isArray(rawDepartments)
    ? rawDepartments
        .map((item): DepartmentOption | null => {
          const record = asRecord(item);
          if (!record) return null;
          const code = textValue(first(record, "code", "departmentCode"));
          if (!code) return null;
          return {
            code,
            name: textValue(first(record, "name", "departmentName"), code),
          };
        })
        .filter((item): item is DepartmentOption => item !== null)
    : [];
  const rawSummary = asRecord(root?.summary);
  const fallbackSummary = items.reduce<RequestQueueSummary>(
    (summary, item) => {
      summary[item.status] += 1;
      if (item.decisionState === "manager_approved") {
        summary.managerApproved += 1;
      }
      if (
        item.decisionState === "supervisor_approved" ||
        item.decisionState === "manager_approved"
      ) {
        summary.supervisorApproved += 1;
      }
      if (item.decisionState === "hr_approved") {
        summary.hrApproved += 1;
      }
      summary.total += 1;
      if (item.allowedActions.length > 0 && item.status === "pending") {
        summary.actionNeeded += 1;
      }
      return summary;
    },
    {
      actionNeeded: 0,
      approved: 0,
      cancelled: 0,
      hrApproved: 0,
      managerApproved: 0,
      pending: 0,
      rejected: 0,
      supervisorApproved: 0,
      total: 0,
    },
  );
  return {
    items,
    total: root
      ? numberValue(first(root, "total", "count"), items.length)
      : items.length,
    departments,
    summary: rawSummary
      ? {
          ...(typeof rawSummary.reviewLater === "number"
            ? { reviewLater: rawSummary.reviewLater }
            : {}),
          actionNeeded: numberValue(
            first(rawSummary, "actionNeeded", "action_needed"),
            fallbackSummary.actionNeeded,
          ),
          approved: numberValue(rawSummary.approved, fallbackSummary.approved),
          cancelled: numberValue(
            rawSummary.cancelled,
            fallbackSummary.cancelled,
          ),
          hrApproved: numberValue(
            first(rawSummary, "hrApproved", "hr_approved"),
            fallbackSummary.hrApproved,
          ),
          managerApproved: numberValue(
            first(rawSummary, "managerApproved", "manager_approved"),
            numberValue(
              first(rawSummary, "supervisorApproved", "supervisor_approved"),
              fallbackSummary.managerApproved,
            ),
          ),
          pending: numberValue(rawSummary.pending, fallbackSummary.pending),
          rejected: numberValue(rawSummary.rejected, fallbackSummary.rejected),
          supervisorApproved: numberValue(
            first(rawSummary, "supervisorApproved", "supervisor_approved"),
            numberValue(
              first(rawSummary, "managerApproved", "manager_approved"),
              fallbackSummary.supervisorApproved,
            ),
          ),
          total: numberValue(rawSummary.total, fallbackSummary.total),
        }
      : fallbackSummary,
  };
}

export function parseRequestDetailPayload(
  payload: unknown,
): RequestDetailPayload | null {
  const outer = asRecord(payload);
  const root = asRecord(outer?.data) ?? outer;
  const request = parseDetail(root?.request ?? root?.item ?? payload);
  if (!request) {
    return null;
  }
  const rawManagers = root
    ? first(root, "managers", "assignmentOptions")
    : undefined;
  const managers = Array.isArray(rawManagers)
    ? rawManagers
        .map(parseManager)
        .filter((manager): manager is ManagerOption => manager !== null)
    : [];
  return { request, managers };
}

export function parseManagerOptions(payload: unknown): ManagerOption[] {
  const outer = asRecord(payload);
  const root = asRecord(outer?.data) ?? outer;
  const rawUsers = root ? first(root, "users", "items") : undefined;
  if (!Array.isArray(rawUsers)) {
    return [];
  }
  return rawUsers
    .map((value): ManagerOption | null => {
      const record = asRecord(value);
      if (
        !record ||
        first(record, "role") !== "manager" ||
        first(record, "isActive", "is_active") === false
      ) {
        return null;
      }
      return parseManager(record);
    })
    .filter((manager): manager is ManagerOption => manager !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function apiErrorMessage(
  payload: unknown,
  fallback = "Something went wrong. Please try again.",
): string {
  const root = asRecord(payload);
  if (!root) {
    return fallback;
  }
  const nested = asRecord(root.error);
  return (
    nullableText(nested?.message) ??
    nullableText(root.message) ??
    (typeof root.error === "string" ? root.error : null) ??
    fallback
  );
}

export function apiErrorCode(payload: unknown): string | null {
  const root = asRecord(payload);
  const error = asRecord(root?.error);
  return nullableText(error?.code) ?? nullableText(root?.code);
}
