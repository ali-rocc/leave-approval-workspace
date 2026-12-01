"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useWorkspaceReadCache } from "@/app/_components/workspace-cache-provider";
import {
  ListSkeleton,
  LoadingFeedback,
} from "@/app/_components/loading-feedback";
import {
  FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  SecureShell,
  UiIcon,
  userRoleLabel,
} from "@/app/_components/secure-shell";
import {
  apiErrorCode,
  apiErrorMessage,
  type ApprovalMode,
  type ApprovalStatus,
  type AuthenticatedUser,
  type DecisionState,
  type ManagerOption,
  parseManagerOptions,
  parseRequestDetailPayload,
  parseRequestListPayload,
  parseSessionPayload,
  type RequestAction,
  type RequestDetail,
  type RequestKind,
  type RequestQueueSummary,
  type RequestSummary,
  type RequestListPayload,
} from "@/lib/domain/approval-ui";
import type { RequestLinkIntent } from "@/lib/domain/request-link";
import { RequestBatchTools } from "./request-batch-tools";
import { canSelectRequest } from "./request-batch";

type QueueView = "action_needed" | "all" | "review_later";

interface Filters {
  category: string;
  from: string;
  to: string;
  decisionState: "all" | DecisionState;
  department: string;
  kind: "all" | RequestKind;
  status: "all" | ApprovalStatus;
  assignedToMe: boolean;
}

const initialFilters: Filters = {
  category: "all",
  from: "",
  to: "",
  decisionState: "all",
  department: "all",
  kind: "all",
  status: "all",
  assignedToMe: false,
};

const requestPageSize = 50;

const emptyQueueSummary: RequestQueueSummary = {
  actionNeeded: 0,
  approved: 0,
  cancelled: 0,
  hrApproved: 0,
  managerApproved: 0,
  pending: 0,
  rejected: 0,
  supervisorApproved: 0,
  total: 0,
};

const defaultDepartments = [
  { code: "doctors", name: "Doctors" },
  { code: "nursing", name: "Nursing / Dental Assistants" },
  { code: "radiology", name: "Radiology" },
  { code: "sterilization", name: "Sterilization" },
  { code: "laboratory", name: "Dental Laboratory" },
  { code: "reception", name: "Reception" },
];

const actionLabels: Record<RequestAction, string> = {
  approve: "Approve",
  reject: "Reject",
  cancel: "Cancel request",
  reopen: "Reopen request",
  override_approve: "Override and approve",
  override_reject: "Override and reject",
};

const actionsRequiringNote = new Set<RequestAction>([
  "reject",
  "cancel",
  "reopen",
  "override_approve",
  "override_reject",
]);

export function scheduleInitialRequestDetailLoad(
  requestId: string,
  loadDetail: (requestId: string) => Promise<void> | void,
): () => void {
  const timeout = setTimeout(() => void loadDetail(requestId), 0);
  return () => clearTimeout(timeout);
}

export function requiredApprovalConfirmation(input: {
  action: RequestAction;
  userRole: AuthenticatedUser["role"];
  workflowStage: RequestSummary["workflowStage"];
}): "balance" | "coverage" | null {
  if (input.action !== "approve") return null;
  if (
    input.workflowStage === "awaiting_supervisor" &&
    input.userRole === "manager"
  ) {
    return "coverage";
  }
  if (
    input.workflowStage === "awaiting_hr" &&
    input.userRole === "hr_manager"
  ) {
    return "balance";
  }
  return null;
}

function formatDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value || "—";
  return new Intl.DateTimeFormat("en", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${value}T00:00:00Z`));
}

function formatTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value || "—";
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Riyadh",
  }).format(date);
}

function titleCase(value: string): string {
  return value
    .replaceAll("_", " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function requestKindLabel(kind: RequestKind): string {
  return kind === "excuse" ? "Excuse" : "Leave";
}

function excuseMinutes(request: Pick<RequestSummary, "startTime" | "endTime">) {
  if (!request.startTime || !request.endTime) return null;
  const [startHours = 0, startMinutes = 0] = request.startTime
    .split(":")
    .map(Number);
  const [endHours = 0, endMinutes = 0] = request.endTime.split(":").map(Number);
  const minutes = endHours * 60 + endMinutes - (startHours * 60 + startMinutes);
  return minutes > 0 ? minutes : null;
}

function durationLabel(minutes: number | null): string {
  if (minutes === null) return "Not supplied";
  if (minutes < 60) return `${minutes} minutes`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return `${hours} ${hours === 1 ? "hour" : "hours"}${remainder ? ` ${remainder} minutes` : ""}`;
}

function replacementLabel(
  value: RequestDetail["replacementAvailability"],
): string {
  if (value === "yes") return "Yes";
  if (value === "no") return "No";
  if (value === "other") return "Other arrangement";
  return "Not supplied";
}

function isAnnualLeave(
  request: Pick<RequestSummary, "leaveCategoryCode" | "requestKind">,
): boolean {
  return (
    request.requestKind === "leave" &&
    request.leaveCategoryCode === "annual_leave"
  );
}

export function requestPrimaryLabel(
  request: Pick<
    RequestSummary,
    | "annualLeaveDays"
    | "endTime"
    | "leaveCategory"
    | "leaveCategoryCode"
    | "requestKind"
    | "startTime"
  >,
): string {
  if (request.requestKind === "excuse") {
    return durationLabel(excuseMinutes(request));
  }
  const category = request.leaveCategory ?? "Unknown category";
  return isAnnualLeave(request) && request.annualLeaveDays !== null
    ? `${category} · ${dayCountLabel(request.annualLeaveDays)}`
    : category;
}

function dayCountLabel(days: number): string {
  return `${days} ${Math.abs(days) === 1 ? "day" : "days"}`;
}

function monthLabel(month: string): string {
  if (!/^\d{4}-\d{2}$/u.test(month)) return month;
  return new Intl.DateTimeFormat("en", {
    month: "long",
    timeZone: "UTC",
    year: "numeric",
  }).format(new Date(`${month}-01T00:00:00Z`));
}

function formattedDateRange(startDate: string, endDate: string): string {
  return startDate === endDate
    ? formatDate(startDate)
    : `${formatDate(startDate)} – ${formatDate(endDate)}`;
}

function dateRange(request: RequestSummary): string {
  const time =
    request.startTime && request.endTime
      ? ` · ${request.startTime}–${request.endTime}`
      : "";
  if (request.startDate === request.endDate) {
    return `${formatDate(request.startDate)}${time}`;
  }
  return `${formatDate(request.startDate)} – ${formatDate(request.endDate)}`;
}

function modeLabel(mode: ApprovalMode): string {
  void mode;
  return "Supervisor - HR - Medical Director";
}

function stageLabel(request: RequestSummary): string {
  if (request.decisionState === "director_approved") {
    return "Medical Director approved";
  }
  if (request.status !== "pending") return titleCase(request.status);
  const labels: Record<RequestSummary["workflowStage"], string> = {
    awaiting_decision: "Awaiting Direct Supervisor",
    awaiting_manager: "Awaiting Direct Supervisor",
    awaiting_supervisor: "Awaiting Direct Supervisor",
    awaiting_hr: "Supervisor checked - Awaiting HR",
    awaiting_director: "HR checked - Awaiting Medical Director",
    unassigned: "Needs supervisor assignment",
    completed: "Completed",
  };
  return labels[request.workflowStage];
}

function fallbackActions(request: RequestDetail): RequestAction[] {
  return request.allowedActions;
}

function StatusPill({ request }: { request: RequestSummary }) {
  return (
    <span
      className={`request-status ${request.status} ${request.workflowStage} ${request.decisionState}`}
    >
      <i />
      {stageLabel(request)}
    </span>
  );
}

interface RequestDrawerProps {
  queueToolsEnabled: boolean;
  onReviewGroup: (
    action: "review_later" | "restore_review",
    note: string,
  ) => Promise<void>;
  detail: RequestDetail | null;
  error: string;
  initialIntent: RequestLinkIntent | null;
  loading: boolean;
  managers: ManagerOption[];
  onAction: (
    action: RequestAction,
    note: string,
    confirmations: {
      balanceVerified: boolean;
      coverageConfirmed: boolean;
    },
  ) => Promise<void>;
  onAssign: (managerId: string | null) => Promise<void>;
  onClose: () => void;
  onEditDates: (
    startDate: string,
    endDate: string,
    note: string,
  ) => Promise<void>;
  refreshing: boolean;
  user: AuthenticatedUser;
}

function RequestDrawer({
  queueToolsEnabled,
  onReviewGroup,
  detail,
  error,
  initialIntent,
  loading,
  managers,
  onAction,
  onAssign,
  onClose,
  onEditDates,
  refreshing,
  user,
}: RequestDrawerProps) {
  const [selectedAction, setSelectedAction] = useState<RequestAction | null>(
    initialIntent,
  );
  const [note, setNote] = useState("");
  const [assignment, setAssignment] = useState(
    detail?.assignedManager?.id ?? "",
  );
  const [editingDates, setEditingDates] = useState(false);
  const [draftStartDate, setDraftStartDate] = useState(detail?.startDate ?? "");
  const [draftEndDate, setDraftEndDate] = useState(detail?.endDate ?? "");
  const [dateEditNote, setDateEditNote] = useState("");
  const [coverageConfirmed, setCoverageConfirmed] = useState(false);
  const [balanceVerified, setBalanceVerified] = useState(false);
  const [reviewNote, setReviewNote] = useState("");

  const allowedActions = detail ? fallbackActions(detail) : [];
  const excuseApprovalIsInsufficient =
    detail?.requestKind === "excuse" &&
    detail.status === "pending" &&
    detail.excuseBalanceImpact?.insufficient === true;
  const isBlockedFinalExcuseApproval = (action: RequestAction) =>
    excuseApprovalIsInsufficient &&
    (action === "override_approve" ||
      (action === "approve" && detail?.workflowStage === "awaiting_director"));
  const effectiveSelectedAction =
    selectedAction && allowedActions.includes(selectedAction)
      ? selectedAction
      : null;
  const showAssignment =
    detail &&
    user.role === "director" &&
    detail.status === "pending" &&
    detail.canAssign;
  const confirmationRequirement =
    effectiveSelectedAction && detail
      ? requiredApprovalConfirmation({
          action: effectiveSelectedAction,
          userRole: user.role,
          workflowStage: detail.workflowStage,
        })
      : null;
  const requiresCoverageConfirmation = confirmationRequirement === "coverage";
  const requiresBalanceVerification = confirmationRequirement === "balance";
  const drawerActionLabel = (action: RequestAction): string => {
    if (action !== "approve") return actionLabels[action];
    if (detail?.workflowStage === "awaiting_supervisor") {
      return "Confirm coverage and approve";
    }
    if (detail?.workflowStage === "awaiting_hr") {
      return "Verify balance and approve";
    }
    if (detail?.workflowStage === "awaiting_director") {
      return "Record final approval";
    }
    return actionLabels[action];
  };

  async function submitAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!effectiveSelectedAction) return;
    if (requiresCoverageConfirmation && !coverageConfirmed) return;
    if (requiresBalanceVerification && !balanceVerified) return;
    await onAction(effectiveSelectedAction, note.trim(), {
      balanceVerified,
      coverageConfirmed,
    });
  }

  async function submitDateEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail || !dateEditNote.trim()) return;
    await onEditDates(draftStartDate, draftEndDate, dateEditNote.trim());
  }

  const canEditDates =
    detail?.canEditDates === true &&
    detail.requestKind === "leave" &&
    user.role === "director" &&
    (detail.status === "pending" || detail.status === "approved");
  const dateRangeInvalid =
    Boolean(draftStartDate && draftEndDate) && draftEndDate < draftStartDate;
  const datesUnchanged =
    detail?.startDate === draftStartDate && detail.endDate === draftEndDate;

  return (
    <div
      className="request-drawer-backdrop"
      role="presentation"
      onMouseDown={onClose}
    >
      <aside
        aria-busy={loading || refreshing}
        aria-label="Request details"
        aria-modal="true"
        className="request-detail-drawer"
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
      >
        <header className="request-drawer-header">
          <div>
            <p className="page-kicker">
              {detail
                ? `Private ${requestKindLabel(detail.requestKind).toLowerCase()} request details`
                : "Private request details"}
            </p>
            <h2>{detail?.employeeName ?? "Loading request…"}</h2>
          </div>
          <button aria-label="Close details" onClick={onClose} type="button">
            <UiIcon name="close" />
          </button>
        </header>

        {loading && !detail ? (
          <div className="request-detail-loading">
            <span className="auth-spinner" />
            <p>Loading authorized details…</p>
          </div>
        ) : error && !detail ? (
          <div className="request-inline-error" role="alert">
            {error}
          </div>
        ) : detail ? (
          <div className="request-drawer-scroll">
            {error ? (
              <div className="request-inline-error" role="alert">
                {error}
              </div>
            ) : null}
            <div className="request-detail-title">
              <StatusPill request={detail} />
              <span className={`request-kind-badge ${detail.requestKind}`}>
                {requestKindLabel(detail.requestKind)}
              </span>
              <span>{modeLabel(detail.approvalMode)}</span>
              <span>Cycle {detail.approvalCycle}</span>
            </div>

            <dl className="request-private-fields">
              <div>
                <dt>Department</dt>
                <dd>{detail.departmentName}</dd>
              </div>
              {detail.requestKind === "leave" ? (
                <>
                  <div>
                    <dt>Leave category</dt>
                    <dd>{detail.leaveCategory ?? "Not supplied"}</dd>
                  </div>
                  <div>
                    <dt>Leave type</dt>
                    <dd>{titleCase(detail.leaveType)}</dd>
                  </div>
                  <div>
                    <dt>Dates</dt>
                    <dd>{dateRange(detail)}</dd>
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <dt>Excuse date</dt>
                    <dd>{formatDate(detail.startDate)}</dd>
                  </div>
                  <div>
                    <dt>Excuse hours</dt>
                    <dd>{durationLabel(excuseMinutes(detail))}</dd>
                  </div>
                  <div>
                    <dt>Time out</dt>
                    <dd>{detail.startTime ?? "Not supplied"}</dd>
                  </div>
                  <div>
                    <dt>Time in</dt>
                    <dd>{detail.endTime ?? "Not supplied"}</dd>
                  </div>
                  <div>
                    <dt>Replacement available</dt>
                    <dd>{replacementLabel(detail.replacementAvailability)}</dd>
                  </div>
                  {detail.replacementDetails ? (
                    <div>
                      <dt>Replacement details</dt>
                      <dd>{detail.replacementDetails}</dd>
                    </div>
                  ) : null}
                </>
              )}
              <div>
                <dt>Employee email</dt>
                <dd>
                  <a href={`mailto:${detail.employeeEmail}`}>
                    {detail.employeeEmail || "—"}
                  </a>
                </dd>
              </div>
              <div>
                <dt>Supervisor</dt>
                <dd>{detail.supervisorEmail ?? "Not supplied"}</dd>
              </div>
              <div>
                <dt>Submitted</dt>
                <dd>{formatTimestamp(detail.submittedAt)}</dd>
              </div>
            </dl>

            {queueToolsEnabled &&
            detail.status === "pending" &&
            (user.role === "director" || detail.reviewLater) ? (
              <section className="request-review-card">
                <h3>
                  {detail.reviewLater
                    ? "In Review later"
                    : "Deal with this request later"}
                </h3>
                <p>
                  {detail.reviewLater
                    ? "This request is pending and excluded from approval queues. The director must restore it before anyone can approve it."
                    : "Move this request out of the main queue and bulk approval. Its dates and balances stay unchanged."}
                </p>
                {detail.reviewLater ? (
                  <p>
                    Moved {formatTimestamp(detail.reviewLater.since)}
                    {detail.reviewLater.note
                      ? ` · ${detail.reviewLater.note}`
                      : ""}
                  </p>
                ) : null}
                {user.role === "director" ? (
                  <>
                    <label>
                      Optional note
                      <textarea
                        maxLength={2000}
                        value={reviewNote}
                        disabled={refreshing}
                        onChange={(event) => setReviewNote(event.target.value)}
                        placeholder="For example: review March leave closer to the date"
                      />
                    </label>
                    <button
                      type="button"
                      className="secondary-button"
                      disabled={refreshing}
                      onClick={() =>
                        void onReviewGroup(
                          detail.reviewLater
                            ? "restore_review"
                            : "review_later",
                          reviewNote,
                        )
                      }
                    >
                      {detail.reviewLater
                        ? "Restore to main queue"
                        : "Move to Review later"}
                    </button>
                  </>
                ) : null}
              </section>
            ) : null}

            {canEditDates ? (
              <section className="request-date-amendment-card">
                <div className="request-date-amendment-heading">
                  <div>
                    <h3>
                      {detail.status === "approved"
                        ? "Adjust approved leave dates"
                        : "Edit requested leave dates"}
                    </h3>
                    <p>
                      Director only. Every change is saved with its reason in
                      the audit timeline.
                    </p>
                  </div>
                  {!editingDates ? (
                    <button
                      className="secondary-button"
                      disabled={refreshing}
                      onClick={() => setEditingDates(true)}
                      type="button"
                    >
                      Edit dates
                    </button>
                  ) : null}
                </div>
                {editingDates ? (
                  <form
                    className="request-date-amendment-form"
                    onSubmit={submitDateEdit}
                  >
                    <div className="request-date-amendment-fields">
                      <label>
                        <span>Leave starts</span>
                        <input
                          disabled={refreshing}
                          onChange={(event) =>
                            setDraftStartDate(event.target.value)
                          }
                          required
                          type="date"
                          value={draftStartDate}
                        />
                      </label>
                      <label>
                        <span>Leave ends</span>
                        <input
                          disabled={refreshing}
                          min={draftStartDate}
                          onChange={(event) =>
                            setDraftEndDate(event.target.value)
                          }
                          required
                          type="date"
                          value={draftEndDate}
                        />
                      </label>
                    </div>
                    <label>
                      <span>Reason for changing the dates</span>
                      <textarea
                        disabled={refreshing}
                        maxLength={1_000}
                        onChange={(event) =>
                          setDateEditNote(event.target.value)
                        }
                        placeholder="For example: Employee returned to work earlier than expected."
                        required
                        rows={3}
                        value={dateEditNote}
                      />
                    </label>
                    {dateRangeInvalid ? (
                      <small className="request-date-amendment-error">
                        The end date cannot be before the start date.
                      </small>
                    ) : (
                      <small>
                        {detail.status === "approved"
                          ? isAnnualLeave(detail)
                            ? "The annual-leave balance and charged workdays will be recalculated immediately."
                            : "The approved calendar period will be updated immediately."
                          : "If a supervisor or HR Manager already reviewed this request, the updated period must be reviewed again."}
                      </small>
                    )}
                    <div className="request-date-amendment-actions">
                      <button
                        className="secondary-button"
                        disabled={refreshing}
                        onClick={() => {
                          setEditingDates(false);
                          setDraftStartDate(detail.startDate);
                          setDraftEndDate(detail.endDate);
                          setDateEditNote("");
                        }}
                        type="button"
                      >
                        Cancel
                      </button>
                      <button
                        className="primary-button"
                        disabled={
                          refreshing ||
                          dateRangeInvalid ||
                          datesUnchanged ||
                          !draftStartDate ||
                          !draftEndDate ||
                          !dateEditNote.trim()
                        }
                        type="submit"
                      >
                        {refreshing ? "Saving…" : "Save new dates"}
                      </button>
                    </div>
                  </form>
                ) : null}
              </section>
            ) : null}

            {isAnnualLeave(detail) && detail.annualLeaveImpacts.length > 0 ? (
              <section
                className="annual-impact-card"
                aria-label="Annual leave balance impact"
              >
                <div className="request-section-heading">
                  <span>
                    <UiIcon name="calendar" />
                    <h3>Annual leave impact</h3>
                  </span>
                  <small>
                    {dayCountLabel(detail.annualLeaveDays ?? 0)} charged
                  </small>
                </div>
                <div className="annual-impact-years">
                  {detail.annualLeaveImpacts.map((impact) => (
                    <article
                      className={impact.insufficient ? "insufficient" : ""}
                      key={impact.year}
                    >
                      <div>
                        <strong>{impact.periodLabel ?? impact.year}</strong>
                        <span>
                          {dayCountLabel(impact.chargeDays)} requested
                        </span>
                      </div>
                      {impact.policyMessage ? (
                        <p role="alert">{impact.policyMessage}</p>
                      ) : null}
                      <dl>
                        <div>
                          <dt>Entitlement</dt>
                          <dd>{impact.entitlementDays}</dd>
                        </div>
                        <div>
                          <dt>Adjustments</dt>
                          <dd>
                            {impact.adjustmentDays > 0 ? "+" : ""}
                            {impact.adjustmentDays}
                          </dd>
                        </div>
                        <div>
                          <dt>Approved used</dt>
                          <dd>{impact.usedDays}</dd>
                        </div>
                        <div>
                          <dt>Pending</dt>
                          <dd>{impact.pendingDays}</dd>
                        </div>
                        <div>
                          <dt>Available now</dt>
                          <dd>{impact.availableDays}</dd>
                        </div>
                        <div>
                          <dt>
                            {detail.status === "pending"
                              ? "After final approval"
                              : "Current available"}
                          </dt>
                          <dd>{impact.availableAfterApproval}</dd>
                        </div>
                      </dl>
                    </article>
                  ))}
                </div>
                {detail.annualLeaveDates.length > 0 ? (
                  <p className="annual-impact-note">
                    <strong>Charged workdays:</strong>{" "}
                    {detail.annualLeaveDates.map(formatDate).join(", ")}
                  </p>
                ) : null}
                {detail.annualLeaveWarning ||
                detail.annualLeaveImpacts.some(
                  (impact) => impact.insufficient,
                ) ? (
                  <div className="annual-impact-warning" role="alert">
                    <UiIcon name="x" />
                    <span>
                      <strong>Insufficient annual leave balance</strong>
                      <small>
                        Final approval is blocked. A director must record an
                        audited balance adjustment in Annual leave, then retry
                        the decision.
                      </small>
                      <Link href="/annual-leave">
                        {user.role === "director"
                          ? "Open annual leave"
                          : "View annual leave"}
                      </Link>
                    </span>
                  </div>
                ) : (
                  <p className="annual-impact-note">
                    Days are deducted only when this request receives final
                    approval.
                  </p>
                )}
              </section>
            ) : null}

            {detail.requestKind === "excuse" && detail.excuseBalanceImpact ? (
              <section
                className="annual-impact-card"
                aria-label="Monthly excuse balance impact"
              >
                <div className="request-section-heading">
                  <span>
                    <UiIcon name="history" />
                    <h3>Monthly excuse allowance</h3>
                  </span>
                  <small>
                    {durationLabel(detail.excuseBalanceImpact.requestedMinutes)}{" "}
                    requested
                  </small>
                </div>
                <div className="annual-impact-years">
                  <article
                    className={
                      detail.excuseBalanceImpact.insufficient
                        ? "insufficient"
                        : ""
                    }
                  >
                    <div>
                      <strong>
                        {monthLabel(detail.excuseBalanceImpact.month)}
                      </strong>
                      <span>Four-hour monthly allowance</span>
                    </div>
                    <dl>
                      <div>
                        <dt>Allowance</dt>
                        <dd>
                          {durationLabel(
                            detail.excuseBalanceImpact.entitlementMinutes,
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt>Adjustments</dt>
                        <dd>
                          {detail.excuseBalanceImpact.adjustmentMinutes > 0
                            ? "+"
                            : ""}
                          {durationLabel(
                            detail.excuseBalanceImpact.adjustmentMinutes,
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt>Approved used</dt>
                        <dd>
                          {durationLabel(
                            detail.excuseBalanceImpact.usedMinutes,
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt>Pending</dt>
                        <dd>
                          {durationLabel(
                            detail.excuseBalanceImpact.pendingMinutes,
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt>Available now</dt>
                        <dd>
                          {durationLabel(
                            detail.excuseBalanceImpact.availableMinutes,
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt>
                          {detail.status === "pending"
                            ? "After final approval"
                            : "Current available"}
                        </dt>
                        <dd>
                          {durationLabel(
                            detail.excuseBalanceImpact.availableAfterApproval,
                          )}
                        </dd>
                      </div>
                    </dl>
                  </article>
                </div>
                {detail.excuseBalanceImpact.insufficient ? (
                  <div className="annual-impact-warning" role="alert">
                    <UiIcon name="x" />
                    <span>
                      <strong>Insufficient monthly excuse balance</strong>
                      <small>
                        Final approval is blocked. A director can record an
                        audited adjustment before the final decision.
                      </small>
                      <Link href="/excuse-balances">
                        {user.role === "director"
                          ? "Open excuse allowance"
                          : "View excuse allowance"}
                      </Link>
                    </span>
                  </div>
                ) : (
                  <p className="annual-impact-note">
                    Time is deducted only when this request receives final
                    approval. Unused time does not carry to another month.
                  </p>
                )}
              </section>
            ) : null}

            <section className="request-copy-block">
              <h3>
                {detail.requestKind === "excuse"
                  ? "Reason for excuse"
                  : "Reason for leave"}
              </h3>
              <p>{detail.reason || "No reason was provided."}</p>
            </section>
            {detail.notes ? (
              <section className="request-copy-block">
                <h3>Submission notes</h3>
                <p>{detail.notes}</p>
              </section>
            ) : null}

            {detail.documentUrl ? (
              <a
                className="request-document-link"
                href={detail.documentUrl}
                rel="noopener noreferrer"
                target="_blank"
              >
                <UiIcon name="document" />
                <span>
                  <strong>Open supporting document</strong>
                  <small>Google Drive permissions still apply</small>
                </span>
                <UiIcon name="chevron" />
              </a>
            ) : null}

            {showAssignment ? (
              <section className="request-assignment-card">
                <div>
                  <h3>Direct Supervisor assignment</h3>
                  <p>
                    Set or correct the first reviewer for this request. The
                    saved change is audited and sends a new supervisor review
                    email.
                  </p>
                </div>
                <div className="request-assignment-controls">
                  <select
                    aria-label="Assigned Direct Supervisor"
                    disabled={refreshing || managers.length === 0}
                    onChange={(event) => setAssignment(event.target.value)}
                    value={assignment}
                  >
                    <option value="">No supervisor assigned</option>
                    {managers.map((manager) => (
                      <option key={manager.id} value={manager.id}>
                        {manager.name} · {manager.email}
                      </option>
                    ))}
                  </select>
                  <button
                    className="secondary-button"
                    disabled={
                      refreshing ||
                      assignment === (detail.assignedManager?.id ?? "")
                    }
                    onClick={() => onAssign(assignment || null)}
                    type="button"
                  >
                    Save
                  </button>
                </div>
                {managers.length === 0 ? (
                  <small>
                    No active Direct Supervisor accounts are available.
                  </small>
                ) : null}
              </section>
            ) : null}

            <section className="request-timeline-section">
              <div className="request-section-heading">
                <span>
                  <UiIcon name="history" />
                  <h3>Audit timeline</h3>
                </span>
                <small>{detail.audit.length} events</small>
              </div>
              {detail.audit.length > 0 ? (
                <ol className="request-timeline">
                  {detail.audit.map((entry) => (
                    <li key={entry.id}>
                      <i />
                      <div>
                        <span>
                          <strong>{titleCase(entry.action)}</strong>
                          <time>{formatTimestamp(entry.createdAt)}</time>
                        </span>
                        <p>
                          {entry.actor.name} ·
                          {entry.actor.email ?? titleCase(entry.actor.role)} ·
                          {entry.target
                            ? ` ${entry.action === "unassign" ? "Removed" : "Assigned to"} ${entry.target.name} ·`
                            : ""}
                          {entry.cycle
                            ? ` Cycle ${entry.cycle}`
                            : " Request status"}
                        </p>
                        {entry.action === "edit_dates" &&
                        entry.previousStartDate &&
                        entry.previousEndDate &&
                        entry.newStartDate &&
                        entry.newEndDate ? (
                          <p className="request-date-change-range">
                            <span>
                              {formattedDateRange(
                                entry.previousStartDate,
                                entry.previousEndDate,
                              )}
                            </span>
                            <strong aria-hidden="true">→</strong>
                            <span>
                              {formattedDateRange(
                                entry.newStartDate,
                                entry.newEndDate,
                              )}
                            </span>
                          </p>
                        ) : null}
                        {entry.coverageConfirmed !== null ? (
                          <p>
                            <strong>Department coverage confirmed:</strong>{" "}
                            {entry.coverageConfirmed ? "Yes" : "No"}
                          </p>
                        ) : null}
                        {entry.balanceVerified !== null ? (
                          <p>
                            <strong>Employee balance verified:</strong>{" "}
                            {entry.balanceVerified ? "Yes" : "No"}
                          </p>
                        ) : null}
                        {entry.note ? (
                          <blockquote>{entry.note}</blockquote>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="request-empty-copy">
                  No decisions have been recorded yet.
                </p>
              )}
            </section>

            {allowedActions.length > 0 ? (
              <section className="request-actions-section">
                <h3>Decision</h3>
                <div className="request-action-buttons">
                  {allowedActions.map((action) => (
                    <button
                      className={`request-action-button ${action}`}
                      disabled={
                        refreshing || isBlockedFinalExcuseApproval(action)
                      }
                      key={action}
                      onClick={() => {
                        setSelectedAction(action);
                        setNote("");
                        setCoverageConfirmed(false);
                        setBalanceVerified(false);
                      }}
                      type="button"
                    >
                      <UiIcon
                        name={
                          action.includes("approve")
                            ? "check"
                            : action === "reopen"
                              ? "history"
                              : "x"
                        }
                      />
                      {drawerActionLabel(action)}
                    </button>
                  ))}
                </div>

                {initialIntent && !allowedActions.includes(initialIntent) ? (
                  <div className="request-inline-error" role="status">
                    The requested{" "}
                    {drawerActionLabel(initialIntent).toLowerCase()} action is
                    not available at this workflow stage.
                  </div>
                ) : null}

                {effectiveSelectedAction ? (
                  <form
                    className="request-action-composer"
                    onSubmit={submitAction}
                  >
                    <label>
                      <span>
                        Decision note
                        {actionsRequiringNote.has(effectiveSelectedAction)
                          ? " (required)"
                          : " (optional)"}
                      </span>
                      <textarea
                        autoFocus
                        maxLength={2000}
                        onChange={(event) => setNote(event.target.value)}
                        placeholder={
                          actionsRequiringNote.has(effectiveSelectedAction)
                            ? "Explain this decision for the audit record…"
                            : "Add context for the audit record…"
                        }
                        required={actionsRequiringNote.has(
                          effectiveSelectedAction,
                        )}
                        rows={3}
                        value={note}
                      />
                    </label>
                    {requiresCoverageConfirmation ? (
                      <label className="request-action-confirmation">
                        <input
                          checked={coverageConfirmed}
                          disabled={refreshing}
                          onChange={(event) =>
                            setCoverageConfirmed(event.target.checked)
                          }
                          required
                          type="checkbox"
                        />
                        <span>
                          I confirm that department coverage has been checked
                          for the requested period.
                        </span>
                      </label>
                    ) : null}
                    {requiresBalanceVerification ? (
                      <label className="request-action-confirmation">
                        <input
                          checked={balanceVerified}
                          disabled={refreshing}
                          onChange={(event) =>
                            setBalanceVerified(event.target.checked)
                          }
                          required
                          type="checkbox"
                        />
                        <span>
                          I verified the employee&apos;s applicable leave or
                          excuse balance.
                        </span>
                      </label>
                    ) : null}
                    <div>
                      <button
                        className="secondary-button"
                        disabled={refreshing}
                        onClick={() => {
                          setSelectedAction(null);
                          setCoverageConfirmed(false);
                          setBalanceVerified(false);
                        }}
                        type="button"
                      >
                        Back
                      </button>
                      <button
                        className={`request-confirm-action ${effectiveSelectedAction}`}
                        disabled={
                          refreshing ||
                          isBlockedFinalExcuseApproval(
                            effectiveSelectedAction,
                          ) ||
                          (actionsRequiringNote.has(effectiveSelectedAction) &&
                            !note.trim()) ||
                          (requiresCoverageConfirmation &&
                            !coverageConfirmed) ||
                          (requiresBalanceVerification && !balanceVerified)
                        }
                        type="submit"
                      >
                        {refreshing
                          ? "Saving…"
                          : drawerActionLabel(effectiveSelectedAction)}
                      </button>
                    </div>
                  </form>
                ) : null}
              </section>
            ) : (
              <div className="request-no-action">
                <UiIcon name="check" />
                <p>No action is required from your account at this stage.</p>
              </div>
            )}
          </div>
        ) : null}
      </aside>
    </div>
  );
}

export function RequestsClient({
  queueToolsEnabled = false,
  initialDepartments = defaultDepartments,
  categories = [],
  initialIntent = null,
  initialUser = null,
  initialRequestId = null,
  initialList,
  initialListUpdatedAt = 0,
}: {
  queueToolsEnabled?: boolean;
  initialDepartments?: Array<{ code: string; name: string }>;
  categories?: Array<{ code: string; name: string }>;
  initialIntent?: RequestLinkIntent | null;
  initialUser?: AuthenticatedUser | null;
  initialRequestId?: string | null;
  initialList?: RequestListPayload | undefined;
  initialListUpdatedAt?: number;
}) {
  const router = useRouter();
  const [user, setUser] = useState<AuthenticatedUser | null>(initialUser);
  const readCache = useWorkspaceReadCache(
    `${user?.id ?? "anonymous"}:${user?.role ?? "viewer"}`,
  );
  const [startingList] = useState(() => {
    const key = "/api/v1/requests?view=action_needed&limit=50&offset=0";
    if (initialList) readCache.seed(key, initialList, initialListUpdatedAt);
    const value = readCache.get<RequestListPayload>(key);
    if (value) readCache.remember("request-count", value.summary.actionNeeded);
    return value;
  });
  const [checkingSession, setCheckingSession] = useState(!initialUser);
  const [view, setView] = useState<QueueView>("action_needed");
  const [filters, setFilters] = useState<Filters>(initialFilters);
  const [employeeSearch, setEmployeeSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [items, setItems] = useState<RequestSummary[]>(
    startingList?.items ?? [],
  );
  const [departments, setDepartments] =
    useState<Array<{ code: string; name: string }>>(initialDepartments);
  const [total, setTotal] = useState(startingList?.total ?? 0);
  const [queueSummary, setQueueSummary] = useState<RequestQueueSummary>(
    startingList?.summary ?? emptyQueueSummary,
  );
  const [loading, setLoading] = useState(!startingList);
  const [listError, setListError] = useState("");
  const [notice, setNotice] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(initialRequestId);
  const [requestedIntent, setRequestedIntent] =
    useState<RequestLinkIntent | null>(initialIntent);
  const [detail, setDetail] = useState<RequestDetail | null>(null);
  const [managers, setManagers] = useState<ManagerOption[]>([]);
  const [detailLoading, setDetailLoading] = useState(Boolean(initialRequestId));
  const [detailError, setDetailError] = useState("");
  const [mutating, setMutating] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchConfirming, setBatchConfirming] = useState(false);
  const [selection, setSelection] = useState<{
    key: string;
    items: RequestSummary[];
  }>({ key: "", items: [] });
  const [loadedQuery, setLoadedQuery] = useState(
    startingList ? "view=action_needed&limit=50&offset=0" : "",
  );
  const listLoadSequence = useRef(0);
  const detailLoadSequence = useRef(0);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setAppliedSearch(employeeSearch.trim());
      setOffset(0);
    }, 250);
    return () => window.clearTimeout(timeout);
  }, [employeeSearch]);

  useEffect(() => {
    let active = true;
    async function loadSession() {
      if (initialUser) return;
      try {
        const response = await fetch("/api/v1/auth/session", {
          cache: "no-store",
          credentials: "same-origin",
        });
        if (!response.ok) {
          router.replace("/login");
          return;
        }
        const session = parseSessionPayload(await response.json());
        if (!session) {
          router.replace("/login");
          return;
        }
        if (session.user.mustChangePassword) {
          router.replace("/change-password");
          return;
        }
        if (session.user.role === "viewer") {
          router.replace("/");
          return;
        }
        if (active) {
          setUser(session.user);
          setCheckingSession(false);
        }
      } catch {
        if (active) {
          setListError("The clinic server could not be reached.");
          setCheckingSession(false);
        }
      }
    }
    void loadSession();
    return () => {
      active = false;
    };
  }, [initialUser, router]);

  const requestQuery = useMemo(() => {
    const query = new URLSearchParams({
      view,
      limit: String(requestPageSize),
      offset: String(offset),
    });
    if (filters.department !== "all") {
      query.set("department", filters.department);
    }
    if (filters.decisionState !== "all") {
      query.set("decisionState", filters.decisionState);
    }
    if (filters.status !== "all") query.set("status", filters.status);
    if (filters.kind !== "all") query.set("kind", filters.kind);
    if (filters.assignedToMe) query.set("assignedToMe", "true");
    if (filters.category !== "all") query.set("category", filters.category);
    if (filters.from) query.set("from", filters.from);
    if (filters.to) query.set("to", filters.to);
    if (appliedSearch) query.set("employee", appliedSearch);
    return query.toString();
  }, [appliedSearch, filters, offset, view]);
  const selectionKey = useMemo(() => {
    const query = new URLSearchParams(requestQuery);
    query.delete("offset");
    query.delete("limit");
    return query.toString();
  }, [requestQuery]);
  const selectedRequests =
    selection.key === selectionKey ? selection.items : [];
  if (selection.key !== selectionKey)
    setSelection({ key: selectionKey, items: [] });
  const queueLocked = mutating || batchBusy || batchConfirming;
  const selectRequests = (selected: RequestSummary[]) =>
    setSelection({ key: selectionKey, items: selected });

  const loadRequests = useCallback(async () => {
    if (!user) return;
    const loadId = ++listLoadSequence.current;
    setLoading(true);
    setListError("");
    try {
      const parsed = await readCache.load(
        `/api/v1/requests?${requestQuery}`,
        async () => {
          const response = await fetch(`/api/v1/requests?${requestQuery}`, {
            cache: "no-store",
            credentials: "same-origin",
          });
          const payload: unknown = await response.json().catch(() => null);
          if (response.status === 401) {
            readCache.clear();
            router.replace("/login");
            throw new Error("Your session has expired.");
          }
          if (response.status === 403) {
            readCache.clear();
            router.replace("/");
            throw new Error("Your access has changed.");
          }
          if (!response.ok) {
            throw new Error(
              apiErrorMessage(payload, "Requests could not be loaded."),
            );
          }
          return parseRequestListPayload(payload);
        },
      );
      if (loadId !== listLoadSequence.current) return;
      readCache.remember("request-count", parsed.summary.actionNeeded);
      window.dispatchEvent(
        new CustomEvent("requests-summary-updated", {
          detail: parsed.summary.actionNeeded,
        }),
      );
      if (offset > 0 && offset >= parsed.total) {
        // Stay in the same filtered queue, stepping back only if its last
        // page disappeared after a decision or a batch operation.
        setOffset(
          Math.max(0, Math.ceil(parsed.total / requestPageSize) - 1) *
            requestPageSize,
        );
        return;
      }
      setItems(parsed.items);
      setLoadedQuery(requestQuery);
      setTotal(parsed.total);
      setQueueSummary(parsed.summary);
      if (parsed.departments.length > 0) {
        setDepartments(parsed.departments);
      } else {
        setDepartments((current) => {
          const merged = new Map(current.map((entry) => [entry.code, entry]));
          parsed.items.forEach((item) =>
            merged.set(item.departmentCode, {
              code: item.departmentCode,
              name: item.departmentName,
            }),
          );
          return [...merged.values()].sort((a, b) =>
            a.name.localeCompare(b.name),
          );
        });
      }
    } catch (error) {
      if (loadId === listLoadSequence.current)
        setListError(
          error instanceof Error
            ? error.message
            : "The clinic server could not be reached. Refresh to retry.",
        );
    } finally {
      if (loadId === listLoadSequence.current) setLoading(false);
    }
  }, [offset, requestQuery, router, user, readCache]);

  useEffect(() => {
    const timeout = window.setTimeout(() => void loadRequests(), 0);
    return () => window.clearTimeout(timeout);
  }, [loadRequests]);

  const loadDetail = useCallback(
    async (id: string) => {
      const loadId = ++detailLoadSequence.current;
      setSelectedId(id);
      const detailUrl = `/api/v1/requests/${encodeURIComponent(id)}`;
      const cached =
        readCache.get<ReturnType<typeof parseRequestDetailPayload>>(detailUrl);
      setDetail(
        (current) => cached?.request ?? (current?.id === id ? current : null),
      );
      setDetailError("");
      setDetailLoading(true);
      try {
        const [parsed, managerOptions] = await Promise.all([
          readCache.load(detailUrl, async () => {
            const response = await fetch(detailUrl, {
              cache: "no-store",
              credentials: "same-origin",
            });
            const payload: unknown = await response.json().catch(() => null);
            if (response.status === 401) {
              readCache.clear();
              router.replace("/login");
              throw new Error("Your session has expired.");
            }
            if (response.status === 403) readCache.clear();
            if (!response.ok) {
              throw new Error(
                apiErrorMessage(
                  payload,
                  "Request details could not be loaded.",
                ),
              );
            }
            const parsed = parseRequestDetailPayload(payload);
            if (!parsed) {
              throw new Error("The request response was incomplete.");
            }
            return parsed;
          }),
          user?.role === "director"
            ? readCache.load("/api/v1/users:managers", async () => {
                const response = await fetch("/api/v1/users", {
                  cache: "no-store",
                  credentials: "same-origin",
                });
                return response.ok
                  ? parseManagerOptions(await response.json())
                  : [];
              })
            : Promise.resolve([]),
        ]);
        if (loadId !== detailLoadSequence.current) return;
        setDetail(parsed.request);
        setManagers(managerOptions.length ? managerOptions : parsed.managers);
      } catch (error) {
        if (loadId === detailLoadSequence.current) {
          setDetail(null);
          setDetailError(
            error instanceof Error
              ? error.message
              : "The clinic server could not be reached.",
          );
        }
      } finally {
        if (loadId === detailLoadSequence.current) setDetailLoading(false);
      }
    },
    [router, user, readCache],
  );

  useEffect(() => {
    if (!initialRequestId || !user) return;
    return scheduleInitialRequestDetailLoad(initialRequestId, loadDetail);
  }, [initialRequestId, loadDetail, user]);

  async function act(
    action: RequestAction,
    note: string,
    confirmations: {
      balanceVerified: boolean;
      coverageConfirmed: boolean;
    },
  ) {
    if (!detail || mutating) return;
    readCache.clear();
    setMutating(true);
    setRequestedIntent(null);
    setDetailError("");
    try {
      const response = await fetch(
        `/api/v1/requests/${encodeURIComponent(detail.id)}/actions`,
        {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            note,
            version: detail.version,
            ...(confirmations.coverageConfirmed
              ? { coverageConfirmed: true }
              : {}),
            ...(confirmations.balanceVerified ? { balanceVerified: true } : {}),
          }),
        },
      );
      const payload: unknown = await response.json().catch(() => null);
      readCache.clear();
      if (!response.ok) {
        const errorCode = apiErrorCode(payload);
        if (errorCode === "ANNUAL_LEAVE_OVERLAP") {
          await loadDetail(detail.id);
          setDetailError(
            apiErrorMessage(
              payload,
              "Final approval was not saved because approved annual leave already covers one or more of these dates. Review the employee's request history.",
            ),
          );
          return;
        }
        if (errorCode === "INSUFFICIENT_ANNUAL_LEAVE") {
          await loadDetail(detail.id);
          setDetailError(
            user?.role === "director"
              ? "Final approval was not saved because the employee does not have enough annual leave. Record an audited adjustment in Annual leave, then try again."
              : "Final approval was not saved because the employee does not have enough annual leave. Ask the Medical Director to review and adjust the balance.",
          );
          return;
        }
        if (errorCode === "INSUFFICIENT_EXCUSE_BALANCE") {
          await loadDetail(detail.id);
          setDetailError(
            user?.role === "director"
              ? "Final approval was not saved because the employee does not have enough excuse time this month. Record an audited adjustment in Excuse hours, then try again."
              : "Final approval was not saved because the employee does not have enough excuse time this month. Ask the Medical Director to review and adjust the balance.",
          );
          return;
        }
        if (response.status === 409) {
          await loadDetail(detail.id);
          await loadRequests();
          setDetailError(
            "This request changed in another session. Its latest state is shown.",
          );
          return;
        }
        setDetailError(
          apiErrorMessage(payload, "The decision could not be saved."),
        );
        return;
      }
      setNotice(
        `${actionLabels[action]} was recorded for ${detail.employeeName}.`,
      );
      const updated = parseRequestDetailPayload(payload);
      if (updated) {
        setDetail(updated.request);
      } else {
        await loadDetail(detail.id);
      }
      // A decision updates the request, not the user's chosen section.
      // Reload its counts and remaining rows using the existing filters.
      selectRequests(
        selectedRequests.filter((request) => request.id !== detail.id),
      );
      await loadRequests();
    } catch {
      setDetailError(
        "Connection interrupted. Refresh this request to check whether the decision was saved.",
      );
    } finally {
      setMutating(false);
    }
  }

  async function assign(managerUserId: string | null) {
    if (!detail || mutating) return;
    readCache.clear();
    setMutating(true);
    setDetailError("");
    try {
      const response = await fetch(
        `/api/v1/requests/${encodeURIComponent(detail.id)}/assignment`,
        {
          method: "PATCH",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ managerUserId, version: detail.version }),
        },
      );
      const payload: unknown = await response.json().catch(() => null);
      readCache.clear();
      if (!response.ok) {
        if (response.status === 409) {
          await loadDetail(detail.id);
          setDetailError(
            "This request changed in another session. Its latest state is shown.",
          );
          return;
        }
        setDetailError(
          apiErrorMessage(payload, "The assignment could not be saved."),
        );
        return;
      }
      setNotice("Direct Supervisor assignment updated.");
      await loadRequests();
      await loadDetail(detail.id);
    } catch {
      setDetailError(
        "The clinic server could not be reached. No assignment was saved.",
      );
    } finally {
      setMutating(false);
    }
  }

  async function changeReviewGroup(
    action: "review_later" | "restore_review",
    note: string,
  ) {
    if (!detail || mutating) return;
    readCache.clear();
    setMutating(true);
    setDetailError("");
    try {
      const response = await fetch(
        `/api/v1/requests/${encodeURIComponent(detail.id)}/review-group`,
        {
          method: "PATCH",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, note, version: detail.version }),
        },
      );
      const payload: unknown = await response.json().catch(() => null);
      readCache.clear();
      if (!response.ok) {
        setDetailError(apiErrorMessage(payload));
        return;
      }
      selectRequests([]);
      setNotice(
        action === "review_later"
          ? "Request moved to Review later. It remains pending until restored."
          : "Request restored to its approval queue.",
      );
      await loadRequests();
      await loadDetail(detail.id);
    } catch {
      setDetailError(
        "Connection interrupted. Refresh to check the request's current group.",
      );
    } finally {
      setMutating(false);
    }
  }

  async function editDates(startDate: string, endDate: string, note: string) {
    if (!detail || mutating || user?.role !== "director") return;
    readCache.clear();
    setMutating(true);
    setDetailError("");
    try {
      const response = await fetch(
        `/api/v1/requests/${encodeURIComponent(detail.id)}/dates`,
        {
          method: "PATCH",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            startDate,
            endDate,
            note,
            version: detail.version,
          }),
        },
      );
      const payload: unknown = await response.json().catch(() => null);
      readCache.clear();
      if (!response.ok) {
        const errorCode = apiErrorCode(payload);
        if (response.status === 409 && errorCode === "VERSION_CONFLICT") {
          await loadDetail(detail.id);
          await loadRequests();
          setDetailError(
            "This request changed in another session. Its latest dates are shown.",
          );
          return;
        }
        if (errorCode === "ANNUAL_LEAVE_OVERLAP") {
          setDetailError(
            apiErrorMessage(
              payload,
              "The new period overlaps another approved annual leave request for this employee.",
            ),
          );
          return;
        }
        if (errorCode === "INSUFFICIENT_ANNUAL_LEAVE") {
          setDetailError(
            apiErrorMessage(
              payload,
              "The new period requires more annual leave than the employee has available.",
            ),
          );
          return;
        }
        setDetailError(
          apiErrorMessage(payload, "The leave dates could not be changed."),
        );
        return;
      }

      const updated = parseRequestDetailPayload(payload);
      if (updated) {
        setDetail(updated.request);
      } else {
        await loadDetail(detail.id);
      }
      await loadRequests();
      setNotice(
        `Leave dates were updated for ${detail.employeeName}. The change was added to the audit timeline.`,
      );
    } catch {
      setDetailError(
        "The clinic server could not be reached. The leave dates were not changed.",
      );
    } finally {
      setMutating(false);
    }
  }

  if (checkingSession || !user) {
    return (
      <main className="auth-page auth-loading" aria-busy="true">
        <span className="auth-spinner" />
        <p>Opening the secure request queue…</p>
        {listError ? <div className="auth-error">{listError}</div> : null}
      </main>
    );
  }

  function showActionNeeded(): void {
    setView("action_needed");
    setFilters((current) => ({
      ...current,
      decisionState: "all",
      status: "all",
    }));
    setOffset(0);
  }

  function showStatus(status: ApprovalStatus): void {
    setView("all");
    setFilters((current) => ({ ...current, decisionState: "all", status }));
    setOffset(0);
  }

  function showDecisionState(decisionState: DecisionState): void {
    setView("all");
    setFilters((current) => ({
      ...current,
      decisionState,
      status: "all",
    }));
    setOffset(0);
  }

  return (
    <SecureShell active="requests" user={user}>
      <main className="request-workspace">
        <header className="request-topbar">
          <div>
            <p className="page-kicker">Daily work</p>
            <h1>Requests</h1>
            <p className="workspace-description">
              Review leave and excuses, confirm decisions and keep future
              reviews organised.
            </p>
          </div>
          <div className="request-user-context">
            <span>{user.name}</span>
            <small>{userRoleLabel(user.role)} access</small>
          </div>
        </header>

        {notice ? (
          <div className="request-notice" role="status">
            <UiIcon name="check" />
            <span>{notice}</span>
            <button
              aria-label="Dismiss notice"
              onClick={() => setNotice("")}
              type="button"
            >
              <UiIcon name="close" />
            </button>
          </div>
        ) : null}

        <section
          className="request-overview"
          inert={queueLocked}
          aria-label="Request status summary"
        >
          <article>
            <button
              className={view === "action_needed" ? "active" : ""}
              onClick={showActionNeeded}
              type="button"
            >
              <span className="request-metric-icon indigo">
                <UiIcon name="requests" />
              </span>
              <span>
                <small>Action needed</small>
                <strong>{queueSummary.actionNeeded}</strong>
              </span>
            </button>
          </article>
          <article>
            <button
              className={
                view === "all" &&
                filters.status === "pending" &&
                filters.decisionState === "all"
                  ? "active"
                  : ""
              }
              onClick={() => showStatus("pending")}
              type="button"
            >
              <span className="request-metric-icon amber">
                <UiIcon name="history" />
              </span>
              <span>
                <small>Pending</small>
                <strong>{queueSummary.pending}</strong>
              </span>
            </button>
          </article>
          <article>
            <button
              className={
                view === "all" &&
                filters.decisionState === "supervisor_approved"
                  ? "active"
                  : ""
              }
              onClick={() => showDecisionState("supervisor_approved")}
              type="button"
            >
              <span className="request-metric-icon blue">
                <UiIcon name="check" />
              </span>
              <span>
                <small>Supervisor checked</small>
                <strong>{queueSummary.supervisorApproved}</strong>
              </span>
            </button>
          </article>
          <article>
            <button
              className={
                view === "all" && filters.decisionState === "hr_approved"
                  ? "active"
                  : ""
              }
              onClick={() => showDecisionState("hr_approved")}
              type="button"
            >
              <span className="request-metric-icon indigo">
                <UiIcon name="check" />
              </span>
              <span>
                <small>HR checked</small>
                <strong>{queueSummary.hrApproved}</strong>
              </span>
            </button>
          </article>
          <article>
            <button
              className={
                view === "all" &&
                filters.status === "approved" &&
                filters.decisionState === "all"
                  ? "active"
                  : ""
              }
              onClick={() => showStatus("approved")}
              type="button"
            >
              <span className="request-metric-icon green">
                <UiIcon name="check" />
              </span>
              <span>
                <small>Approved</small>
                <strong>{queueSummary.approved}</strong>
              </span>
            </button>
          </article>
          <article>
            <button
              className={
                view === "all" &&
                filters.status === "rejected" &&
                filters.decisionState === "all"
                  ? "active"
                  : ""
              }
              onClick={() => showStatus("rejected")}
              type="button"
            >
              <span className="request-metric-icon red">
                <UiIcon name="x" />
              </span>
              <span>
                <small>Rejected</small>
                <strong>{queueSummary.rejected}</strong>
              </span>
            </button>
          </article>
          <article>
            <button
              className={
                view === "all" &&
                filters.status === "cancelled" &&
                filters.decisionState === "all"
                  ? "active"
                  : ""
              }
              onClick={() => showStatus("cancelled")}
              type="button"
            >
              <span className="request-metric-icon gray">
                <UiIcon name="close" />
              </span>
              <span>
                <small>Cancelled</small>
                <strong>{queueSummary.cancelled}</strong>
              </span>
            </button>
          </article>
        </section>

        <section className="request-list-card" aria-busy={loading}>
          <div className="request-list-toolbar" inert={queueLocked}>
            <div
              className="request-view-tabs"
              role="group"
              aria-label="Request view"
            >
              <button
                aria-pressed={view === "action_needed"}
                className={view === "action_needed" ? "active" : ""}
                onClick={() => {
                  showActionNeeded();
                }}
                type="button"
              >
                Action needed
              </button>
              <button
                aria-pressed={view === "all"}
                className={view === "all" ? "active" : ""}
                onClick={() => {
                  setView("all");
                  setOffset(0);
                }}
                type="button"
              >
                {queueToolsEnabled ? "Active and history" : "All and history"}
              </button>
              {queueToolsEnabled ? (
                <button
                  aria-pressed={view === "review_later"}
                  className={view === "review_later" ? "active" : ""}
                  type="button"
                  onClick={() => {
                    setView("review_later");
                    setFilters(initialFilters);
                    setEmployeeSearch("");
                    setOffset(0);
                  }}
                >
                  Review later ({queueSummary.reviewLater ?? 0})
                </button>
              ) : null}
            </div>
            <label className="request-search">
              <UiIcon name="search" />
              <span className="sr-only">Search by employee</span>
              <input
                onChange={(event) => setEmployeeSearch(event.target.value)}
                placeholder="Search employee…"
                type="search"
                value={employeeSearch}
              />
            </label>
          </div>

          <p className="request-view-explanation">
            {view === "review_later"
              ? "Deferred requests stay pending here until the director restores them. They are excluded from bulk approval."
              : view === "action_needed"
                ? "Requests ready for your review. Filter the list, then open a request or select several to act together."
                : queueToolsEnabled
                  ? "Browse active requests and previous decisions. Deferred requests are kept in Review later."
                  : "Browse requests and previous decisions across every approval stage."}
          </p>
          <div className="request-filters" inert={queueLocked}>
            <span>
              <UiIcon name="filter" />
              Filters
            </span>
            <label>
              <span className="sr-only">Department</span>
              <select
                onChange={(event) => {
                  setFilters((current) => ({
                    ...current,
                    department: event.target.value,
                  }));
                  setOffset(0);
                }}
                value={filters.department}
              >
                <option value="all">All departments</option>
                {departments.map((department) => (
                  <option key={department.code} value={department.code}>
                    {department.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="request-kind-filter">
              <span className="sr-only">Request type</span>
              <select
                onChange={(event) => {
                  setFilters((current) => ({
                    ...current,
                    kind: event.target.value as Filters["kind"],
                  }));
                  setOffset(0);
                }}
                value={filters.kind}
              >
                <option value="all">All request types</option>
                <option value="leave">Leave</option>
                <option value="excuse">Excuse</option>
              </select>
            </label>
            <label>
              <span className="sr-only">Status</span>
              <select
                onChange={(event) => {
                  const status = event.target.value as Filters["status"];
                  setFilters((current) => ({
                    ...current,
                    status,
                  }));
                  if (
                    status === "approved" ||
                    status === "rejected" ||
                    status === "cancelled"
                  ) {
                    setView("all");
                  }
                  setOffset(0);
                }}
                value={filters.status}
              >
                <option value="all">All statuses</option>
                <option value="pending">Pending</option>
                <option value="approved">Approved</option>
                <option value="rejected">Rejected</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </label>
            <label>
              <span className="sr-only">Decision state</span>
              <select
                onChange={(event) => {
                  setFilters((current) => ({
                    ...current,
                    decisionState: event.target
                      .value as Filters["decisionState"],
                  }));
                  setView("all");
                  setOffset(0);
                }}
                value={filters.decisionState}
              >
                <option value="all">All decision states</option>
                <option value="awaiting_supervisor">
                  Awaiting Direct Supervisor
                </option>
                <option value="supervisor_approved">
                  Supervisor checked - Awaiting HR
                </option>
                <option value="hr_approved">
                  HR checked - Awaiting Medical Director
                </option>
                <option value="director_approved">
                  Medical Director approved
                </option>
                <option value="rejected">Rejected</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </label>
            <label className="request-assigned-filter">
              <input
                checked={filters.assignedToMe}
                onChange={(event) => {
                  setFilters((current) => ({
                    ...current,
                    assignedToMe: event.target.checked,
                  }));
                  setOffset(0);
                }}
                type="checkbox"
              />
              Assigned to me
            </label>
            {queueToolsEnabled ? (
              <>
                <label>
                  <span className="sr-only">Leave category</span>
                  <select
                    value={filters.category}
                    onChange={(event) => {
                      setFilters((current) => ({
                        ...current,
                        category: event.target.value,
                      }));
                      setOffset(0);
                    }}
                  >
                    <option value="all">All leave categories</option>
                    {categories.map((category) => (
                      <option key={category.code} value={category.code}>
                        {category.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="request-date-filter">
                  <span>Dates from</span>
                  <input
                    type="date"
                    value={filters.from}
                    onChange={(event) => {
                      setFilters((current) => ({
                        ...current,
                        from: event.target.value,
                      }));
                      setOffset(0);
                    }}
                  />
                </label>
                <label className="request-date-filter">
                  <span>Through</span>
                  <input
                    type="date"
                    min={filters.from || undefined}
                    value={filters.to}
                    onChange={(event) => {
                      setFilters((current) => ({
                        ...current,
                        to: event.target.value,
                      }));
                      setOffset(0);
                    }}
                  />
                </label>
              </>
            ) : null}
            <button
              disabled={
                filters.department === "all" &&
                filters.kind === "all" &&
                filters.status === "all" &&
                filters.decisionState === "all" &&
                filters.category === "all" &&
                !filters.from &&
                !filters.to &&
                !filters.assignedToMe &&
                !employeeSearch
              }
              onClick={() => {
                setFilters(initialFilters);
                setEmployeeSearch("");
                setOffset(0);
              }}
              type="button"
            >
              Clear
            </button>
          </div>

          {queueToolsEnabled ? (
            <RequestBatchTools
              key={selectionKey}
              items={items}
              selected={selectedRequests}
              query={requestQuery}
              user={user}
              later={view === "review_later"}
              busy={
                batchBusy ||
                loading ||
                loadedQuery !== requestQuery ||
                employeeSearch.trim() !== appliedSearch ||
                !!listError
              }
              onBusy={setBatchBusy}
              onConfirming={setBatchConfirming}
              onSelect={selectRequests}
              onComplete={async () => {
                readCache.clear();
                await loadRequests();
              }}
            />
          ) : null}

          {listError ? (
            <div className="request-list-error" role="alert">
              <span>{listError}</span>
              <button
                onClick={() => {
                  readCache.clear();
                  void loadRequests();
                }}
                type="button"
              >
                Retry
              </button>
            </div>
          ) : null}

          <LoadingFeedback
            busy={loading}
            label={
              loadedQuery && loadedQuery !== requestQuery
                ? "Updating results…"
                : "Refreshing…"
            }
          />
          <div
            className="request-table"
            role="table"
            aria-busy={loading}
            aria-label="Leave and excuse requests"
          >
            <div className="request-table-head" role="row">
              <span role="columnheader">Employee</span>
              <span role="columnheader">Request</span>
              <span role="columnheader">Dates</span>
              <span role="columnheader">Workflow</span>
              <span role="columnheader">Stage</span>
              <span aria-hidden="true" />
            </div>
            {loading && items.length === 0 ? (
              <ListSkeleton label="Loading requests" />
            ) : items.length > 0 ? (
              items.map((request) => (
                <div
                  className="request-table-row"
                  key={request.id}
                  onClick={() => {
                    if (queueLocked) return;
                    setRequestedIntent(null);
                    void loadDetail(request.id);
                  }}
                  role="row"
                >
                  <span className="request-employee-cell" role="cell">
                    <span className="request-select-employee">
                      {queueToolsEnabled &&
                      canSelectRequest(
                        request,
                        user.role,
                        view === "review_later",
                      ) ? (
                        <input
                          type="checkbox"
                          aria-label={`Select ${request.employeeName}, ${request.startDate} to ${request.endDate}`}
                          disabled={
                            queueLocked ||
                            loading ||
                            loadedQuery !== requestQuery ||
                            !!listError ||
                            employeeSearch.trim() !== appliedSearch
                          }
                          checked={selectedRequests.some(
                            (selected) => selected.id === request.id,
                          )}
                          onClick={(event) => event.stopPropagation()}
                          onChange={(event) =>
                            selectRequests(
                              event.target.checked
                                ? [...selectedRequests, request]
                                : selectedRequests.filter(
                                    (selected) => selected.id !== request.id,
                                  ),
                            )
                          }
                        />
                      ) : null}
                      <button
                        className="request-open-details"
                        type="button"
                        disabled={queueLocked}
                        onClick={(event) => {
                          event.stopPropagation();
                          setRequestedIntent(null);
                          void loadDetail(request.id);
                        }}
                      >
                        {request.employeeName}
                      </button>
                    </span>
                    <small>{request.departmentName}</small>
                  </span>
                  <span className="request-leave-cell" role="cell">
                    <span
                      className={`request-kind-badge ${request.requestKind}`}
                    >
                      {requestKindLabel(request.requestKind)}
                    </span>
                    <strong>{requestPrimaryLabel(request)}</strong>
                    {request.annualLeaveWarning ? (
                      <small className="request-balance-warning">
                        Balance needs attention
                      </small>
                    ) : null}
                    <small>
                      {request.requestKind === "leave"
                        ? `Type: ${titleCase(request.leaveType)} · `
                        : ""}
                      Submitted {formatTimestamp(request.submittedAt)}
                    </small>
                  </span>
                  <span className="request-date-cell" role="cell">
                    {dateRange(request)}
                  </span>
                  <span className="request-mode-cell" role="cell">
                    {modeLabel(request.approvalMode)}
                  </span>
                  <span role="cell">
                    <StatusPill request={request} />
                    {request.reviewLater ? (
                      <small className="request-review-badge">
                        Review later
                      </small>
                    ) : null}
                  </span>
                  <span className="request-row-chevron" aria-hidden="true">
                    <UiIcon name="chevron" />
                  </span>
                </div>
              ))
            ) : (
              <div className="request-empty-list">
                <span>
                  <UiIcon
                    name={view === "action_needed" ? "check" : "search"}
                  />
                </span>
                <h2>
                  {view === "action_needed"
                    ? "Your queue is clear"
                    : "No matching requests"}
                </h2>
                <p>
                  {view === "action_needed"
                    ? "There are no request decisions waiting for this account."
                    : "Try changing or clearing the current filters."}
                </p>
              </div>
            )}
          </div>
          {total > requestPageSize ? (
            <div className="request-pagination" aria-label="Request pages">
              <span>
                Showing {offset + 1}–{Math.min(offset + items.length, total)} of{" "}
                {total}
              </span>
              <div>
                <button
                  disabled={offset === 0 || loading || queueLocked}
                  onClick={() =>
                    setOffset((current) =>
                      Math.max(0, current - requestPageSize),
                    )
                  }
                  type="button"
                >
                  Previous
                </button>
                <button
                  disabled={
                    offset + items.length >= total || loading || queueLocked
                  }
                  onClick={() =>
                    setOffset((current) => current + requestPageSize)
                  }
                  type="button"
                >
                  Next
                </button>
              </div>
            </div>
          ) : null}
        </section>
      </main>

      {selectedId ? (
        <RequestDrawer
          queueToolsEnabled={queueToolsEnabled}
          onReviewGroup={changeReviewGroup}
          key={`${selectedId}:${detail?.version ?? "loading"}:${requestedIntent ?? "none"}`}
          detail={detail}
          error={detailError}
          initialIntent={requestedIntent}
          loading={detailLoading}
          managers={managers}
          onAction={act}
          onAssign={assign}
          onClose={() => {
            if (!mutating) {
              ++detailLoadSequence.current;
              setSelectedId(null);
              setDetail(null);
              setDetailError("");
              setRequestedIntent(null);
              if (initialRequestId) {
                window.history.replaceState(null, "", "/requests");
              }
            }
          }}
          onEditDates={editDates}
          refreshing={mutating || detailLoading}
          user={user}
        />
      ) : null}
    </SecureShell>
  );
}
