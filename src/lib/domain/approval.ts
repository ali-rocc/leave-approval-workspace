import { z } from "zod";

import {
  APPROVAL_MODES,
  REQUEST_STATUSES,
  type ApprovalMode,
} from "@/lib/domain/leave-request";
import type { ReplacementAvailability } from "@/lib/domain/excuse-request";
import type { ExcuseBalanceImpact } from "@/lib/domain/excuse-balance";
import type { AnnualLeaveImpact } from "@/lib/domain/annual-leave";

export const REQUEST_KINDS = ["leave", "excuse"] as const;

export const APPROVAL_ACTIONS = [
  "approve",
  "reject",
  "cancel",
  "reopen",
  "override_approve",
  "override_reject",
] as const;
export const WORKFLOW_STAGES = [
  "manager_decision",
  "supervisor_review",
  "hr_review",
  "director_review",
  "complete",
] as const;
export const DECISION_STATES = [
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
] as const;

export type ApprovalActionName = (typeof APPROVAL_ACTIONS)[number];
export type DecisionState = (typeof DECISION_STATES)[number];
export type WorkflowStage = (typeof WORKFLOW_STAGES)[number];
export type ApprovalActorRole =
  "viewer" | "manager" | "hr_manager" | "director";

export interface ApprovalActor {
  displayName: string;
  email: string;
  id: string;
  role: ApprovalActorRole;
}

export const approvalActionInputSchema = z.strictObject({
  action: z.enum(APPROVAL_ACTIONS),
  balanceVerified: z.boolean().optional(),
  coverageConfirmed: z.boolean().optional(),
  note: z.string().trim().max(4_000).optional(),
  version: z.int().min(1),
});

const leaveDatePattern = /^\d{4}-\d{2}-\d{2}$/u;
const leaveDateMilliseconds = 86_400_000;
const maximumLeaveDateSpanDays = 366;

function isValidLeaveDate(value: string): boolean {
  if (!leaveDatePattern.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return (
    Number.isFinite(parsed) &&
    new Date(parsed).toISOString().slice(0, 10) === value &&
    Number(value.slice(0, 4)) >= 2000
  );
}

const leaveDateSchema = z
  .string()
  .refine(isValidLeaveDate, "Must be a valid ISO date (YYYY-MM-DD)");

export const leaveRequestDatesUpdateSchema = z
  .strictObject({
    endDate: leaveDateSchema,
    note: z.string().trim().min(1).max(4_000),
    startDate: leaveDateSchema,
    version: z.int().min(1),
  })
  .superRefine((value, context) => {
    if (value.endDate < value.startDate) {
      context.addIssue({
        code: "custom",
        message: "endDate must be on or after startDate",
        path: ["endDate"],
      });
      return;
    }
    const inclusiveDays =
      (Date.parse(`${value.endDate}T00:00:00Z`) -
        Date.parse(`${value.startDate}T00:00:00Z`)) /
        leaveDateMilliseconds +
      1;
    if (inclusiveDays > maximumLeaveDateSpanDays) {
      context.addIssue({
        code: "custom",
        message: `A request cannot span more than ${maximumLeaveDateSpanDays} calendar days`,
        path: ["endDate"],
      });
    }
  });

export const requestAssignmentInputSchema = z.strictObject({
  managerUserId: z.string().trim().min(1).max(200).nullable(),
  version: z.int().min(1),
});

export const workflowSettingsUpdateSchema = z.strictObject({
  approvalMode: z.literal("supervisor_then_director"),
});

export const requestListQuerySchema = z
  .strictObject({
    assignedToMe: z.boolean().default(false),
    category: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9_]+$/u)
      .optional(),
    decisionState: z.enum(DECISION_STATES).optional(),
    department: z.string().trim().min(1).max(64).optional(),
    employee: z.string().trim().max(200).optional(),
    employeeId: z.string().trim().min(1).max(200).optional(),
    from: leaveDateSchema.optional(),
    limit: z.int().min(1).max(250).default(100),
    kind: z.enum(REQUEST_KINDS).optional(),
    mode: z.enum(APPROVAL_MODES).optional(),
    offset: z.int().min(0).default(0),
    source: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9_]+$/u)
      .optional(),
    status: z.enum(REQUEST_STATUSES).optional(),
    to: leaveDateSchema.optional(),
    view: z
      .enum(["action_needed", "all", "review_later"])
      .default("action_needed"),
  })
  .refine((query) => !query.from || !query.to || query.from <= query.to, {
    message: "to must be on or after from",
    path: ["to"],
  });

export type ApprovalActionInput = z.infer<typeof approvalActionInputSchema>;
export type LeaveRequestDatesUpdateInput = z.infer<
  typeof leaveRequestDatesUpdateSchema
>;
export type RequestAssignmentInput = z.infer<
  typeof requestAssignmentInputSchema
>;
export type RequestListQuery = z.infer<typeof requestListQuerySchema>;
/**
 * Repository callers may still read or migrate legacy direct-mode records.
 * Browser input is narrower and is enforced by workflowSettingsUpdateSchema.
 */
export interface WorkflowSettingsUpdate {
  approvalMode: ApprovalMode;
}

export interface AssignedManager {
  displayName: string;
  email: string;
  id: string;
  isActive: boolean;
}

export interface RequestSummary {
  reviewLater?: import("./request-review").RequestReviewHold | null;
  allowedActions: ApprovalActionName[];
  annualLeaveDays: number | null;
  annualLeaveWarning: boolean;
  approvalCycle: number;
  approvalMode: ApprovalMode;
  assignedManager: AssignedManager | null;
  canAssign: boolean;
  canEditDates: boolean;
  decisionState: DecisionState;
  departmentCode: string;
  departmentName: string;
  durationMinutes: number | null;
  employeeId: string | null;
  employeeName: string;
  endDate: string;
  endTime: string | null;
  id: string;
  leaveCategory: string | null;
  leaveCategoryCode: string;
  leaveType: string;
  requestKind: (typeof REQUEST_KINDS)[number];
  startDate: string;
  startTime: string | null;
  status: (typeof REQUEST_STATUSES)[number];
  source: string;
  submittedAt: string;
  supervisorEmail: string | null;
  version: number;
  workflowStage: WorkflowStage;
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

interface AuditActor {
  displayName: string | null;
  email: string | null;
  id: string | null;
}

export type RequestAuditEvent =
  | {
      action: "review_later" | "restore_review";
      actor: AuditActor;
      approvalCycle: number;
      id: string;
      kind: "review_queue";
      note: string;
      occurredAt: string;
    }
  | {
      action: ApprovalActionName | "assign" | "unassign";
      actor: AuditActor;
      approvalCycle: number;
      balanceVerified: boolean | null;
      coverageConfirmed: boolean | null;
      id: string;
      kind: "approval_action";
      note: string | null;
      occurredAt: string;
      stage: Exclude<WorkflowStage, "complete">;
      targetUser: AuditActor | null;
    }
  | {
      actor: AuditActor;
      id: string;
      kind: "status_change";
      newStatus: (typeof REQUEST_STATUSES)[number];
      note: string | null;
      occurredAt: string;
      previousStatus: (typeof REQUEST_STATUSES)[number] | null;
    }
  | {
      action: "edit_dates";
      actor: AuditActor;
      approvalCycle: number;
      id: string;
      kind: "date_change";
      newEndDate: string;
      newStartDate: string;
      note: string;
      occurredAt: string;
      previousApprovalCycle: number;
      previousEndDate: string;
      previousStartDate: string;
      requestStatus: (typeof REQUEST_STATUSES)[number];
    };

export interface RequestDetail extends RequestSummary {
  annualLeaveDates: string[];
  annualLeaveImpacts: AnnualLeaveImpact[];
  audit: RequestAuditEvent[];
  documentUrl: string | null;
  employeeEmail: string;
  externalRequestId: string;
  excuseBalanceImpact: ExcuseBalanceImpact | null;
  notes: string;
  reason: string;
  replacementAvailability: ReplacementAvailability | null;
  replacementDetails: string | null;
}

export interface WorkflowSettings {
  approvalMode: ApprovalMode;
  updatedAt: string;
  updatedBy: Pick<ApprovalActor, "displayName" | "email" | "id"> | null;
}

export type ApprovalMutationResult =
  | { kind: "ok"; request: RequestDetail }
  | { kind: "forbidden" }
  | { kind: "not_found" }
  | { kind: "conflict" }
  | {
      balances: Array<{
        availableDays: number;
        requestedDays: number;
        year: number;
      }>;
      kind: "insufficient_annual_leave";
      message?: string;
    }
  | { kind: "annual_leave_employee_required" }
  | {
      balance: {
        availableMinutes: number;
        month: string;
        requestedMinutes: number;
      };
      kind: "insufficient_excuse_balance";
    }
  | { kind: "excuse_employee_required" }
  | { kind: "annual_schedule_required" }
  | { dates: string[]; kind: "annual_leave_overlap" }
  | { kind: "invalid"; message: string };

export type LeaveRequestDatesMutationResult =
  | { kind: "ok"; request: RequestDetail }
  | { kind: "forbidden" }
  | { kind: "not_found" }
  | { kind: "conflict" }
  | {
      balances: Array<{
        availableDays: number;
        requestedDays: number;
        year: number;
      }>;
      kind: "insufficient_annual_leave";
      message?: string;
    }
  | { kind: "annual_leave_employee_required" }
  | { kind: "annual_schedule_required" }
  | { kind: "annual_no_chargeable_days" }
  | { dates: string[]; kind: "annual_leave_overlap" }
  | { kind: "invalid"; message: string };
