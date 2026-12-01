export type NotificationEventType =
  | "annual_leave_reminder"
  | "account_email_changed_alert"
  | "account_email_verification"
  | "manager_review"
  | "hr_review"
  | "director_review"
  | "director_submission_notice"
  | "employee_approved"
  | "employee_cancelled"
  | "employee_birthday"
  | "employee_receipt"
  | "employee_rejected"
  | "submission_staff_issue"
  | "submission_applicant_issue"
  | "unassigned_hr_review"
  | "unassigned_request";

export type NotificationRequestKind = "leave" | "excuse";
export type EmployeeDecisionEventType =
  "employee_approved" | "employee_cancelled" | "employee_rejected";

interface ClaimedNotificationBase {
  eventType: NotificationEventType;
  id: string;
  leaseToken: string;
  recipientDisplayName: string;
  recipientEmail: string;
}

interface ClaimedRequestNotificationBase extends ClaimedNotificationBase {
  approvalCycle: number;
  departmentName: string;
  employeeName: string;
  endDate: string;
  leaveRequestId: string;
  leaveTypeName: string;
  requestKind: NotificationRequestKind;
  requestVersion: number;
  startDate: string;
}

export interface ClaimedRequestReviewNotificationData extends ClaimedRequestNotificationBase {
  eventType: Exclude<
    NotificationEventType,
    | "account_email_changed_alert"
    | "account_email_verification"
    | "employee_birthday"
    | EmployeeDecisionEventType
    | "submission_staff_issue"
    | "submission_applicant_issue"
    | "annual_leave_reminder"
  >;
}

export interface ClaimedEmployeeDecisionNotificationData extends ClaimedRequestNotificationBase {
  decisionReason: string | null;
  eventType: EmployeeDecisionEventType;
}

export type ClaimedRequestNotificationData =
  | ClaimedEmployeeDecisionNotificationData
  | ClaimedRequestReviewNotificationData;

export interface ClaimedAccountEmailNotificationData extends ClaimedNotificationBase {
  /** Transiently derived by the app. It is never persisted or returned alone. */
  confirmationToken: string | null;
  eventType: "account_email_changed_alert" | "account_email_verification";
}

export interface ClaimedBirthdayNotificationData extends ClaimedNotificationBase {
  eventType: "employee_birthday";
}

export type ClaimedNotificationData =
  | ClaimedServiceLeaveReminder
  | ClaimedSubmissionNotificationData
  | ClaimedAccountEmailNotificationData
  | ClaimedBirthdayNotificationData
  | ClaimedRequestNotificationData;

export interface ClaimedServiceLeaveReminder extends ClaimedNotificationBase {
  eventType: "annual_leave_reminder";
  employeeId: string;
  employeeName: string;
  departmentName: string;
  periodStart: string;
  anniversary: string;
  remaining: number;
  pending: number;
  approvedFuture: number;
}

export interface ClaimedSubmissionNotificationData extends ClaimedNotificationBase {
  eventType: "submission_staff_issue" | "submission_applicant_issue";
  submissionId: string;
  employeeName: string;
  issues: Array<{ field: string; message: string; category: string }>;
}

export interface RenderedNotification {
  approveUrl: string | null;
  eventType: NotificationEventType;
  html: string;
  id: string;
  leaseToken: string;
  recipientDisplayName: string;
  recipientEmail: string;
  rejectUrl: string | null;
  reviewUrl: string | null;
  subject: string;
  text: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function isAccountEmailNotification(
  job: ClaimedNotificationData,
): job is ClaimedAccountEmailNotificationData {
  return (
    job.eventType === "account_email_verification" ||
    job.eventType === "account_email_changed_alert"
  );
}

function isBirthdayNotification(
  job: ClaimedNotificationData,
): job is ClaimedBirthdayNotificationData {
  return job.eventType === "employee_birthday";
}

function requestUrl(
  appBaseUrl: string,
  requestId: string,
  intent?: "approve" | "reject",
): string {
  const url = new URL("/requests", appBaseUrl);
  url.searchParams.set("id", requestId);
  if (intent) url.searchParams.set("intent", intent);
  return url.toString();
}

function requestLabelFor(
  job: ClaimedRequestNotificationData,
): "Excuse" | "Leave" {
  return job.requestKind === "excuse" ? "Excuse" : "Leave";
}

function isEmployeeDecisionEvent(
  eventType: NotificationEventType,
): eventType is EmployeeDecisionEventType {
  return (
    eventType === "employee_approved" ||
    eventType === "employee_cancelled" ||
    eventType === "employee_rejected"
  );
}

function isEmployeeDecisionNotification(
  job: ClaimedNotificationData,
): job is ClaimedEmployeeDecisionNotificationData {
  return isEmployeeDecisionEvent(job.eventType);
}

function decisionStatusFor(
  eventType: EmployeeDecisionEventType,
): "approved" | "cancelled" | "rejected" {
  if (eventType === "employee_approved") return "approved";
  if (eventType === "employee_rejected") return "rejected";
  return "cancelled";
}

function subjectFor(job: ClaimedRequestNotificationData): string {
  const requestLabel = requestLabelFor(job);
  if (isEmployeeDecisionEvent(job.eventType)) {
    return `Your ${requestLabel.toLowerCase()} request was ${decisionStatusFor(job.eventType)}`;
  }
  if (job.eventType === "employee_receipt") {
    return `Your ${requestLabel.toLowerCase()} request was received`;
  }
  if (job.eventType === "director_review") {
    return `Final ${requestLabel.toLowerCase()} approval needed: ${job.employeeName}`;
  }
  if (job.eventType === "hr_review") {
    return `HR ${requestLabel.toLowerCase()} balance review needed: ${job.employeeName}`;
  }
  if (job.eventType === "director_submission_notice") {
    return `New ${requestLabel.toLowerCase()} submitted - supervisor review pending: ${job.employeeName}`;
  }
  if (job.eventType === "unassigned_hr_review") {
    return `${requestLabel} is waiting for an HR manager: ${job.employeeName}`;
  }
  if (job.eventType === "unassigned_request") {
    return `${requestLabel} needs a direct supervisor: ${job.employeeName}`;
  }
  return `Direct supervisor review needed: ${job.employeeName}`;
}

function renderEmployeeDecision(
  job: ClaimedEmployeeDecisionNotificationData,
): RenderedNotification {
  const requestLabel = requestLabelFor(job);
  const lowerRequestLabel = requestLabel.toLowerCase();
  const decisionStatus = decisionStatusFor(job.eventType);
  const heading = `Your ${lowerRequestLabel} request was ${decisionStatus}`;
  const statusLabel =
    decisionStatus.charAt(0).toUpperCase() + decisionStatus.slice(1);
  const reasonLabel =
    decisionStatus === "approved" ? "Decision note" : "Reason";
  const decisionReason =
    job.decisionReason ?? "No additional decision note was provided.";
  const statusColor =
    decisionStatus === "approved"
      ? "#166534"
      : decisionStatus === "rejected"
        ? "#991b1b"
        : "#475569";
  const escaped = {
    dateRange: escapeHtml(`${job.startDate} to ${job.endDate}`),
    heading: escapeHtml(heading),
    leaveType: escapeHtml(job.leaveTypeName),
    reason: escapeHtml(decisionReason),
    reasonLabel: escapeHtml(reasonLabel),
    recipient: escapeHtml(job.recipientDisplayName),
    requestLabel: escapeHtml(requestLabel),
    statusLabel: escapeHtml(statusLabel),
  };

  const html = `<!doctype html><html lang="en"><body style="background:#f6f7fb;color:#172033;font-family:Arial,sans-serif;margin:0;padding:24px"><main style="background:#fff;border:1px solid #e3e7ef;border-radius:12px;margin:auto;max-width:620px;padding:28px"><p style="color:#64748b;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase">Leave Approval Workspace</p><h1 style="font-size:22px;margin:8px 0 20px">${escaped.heading}</h1><p>Hello ${escaped.recipient},</p><p><span style="background:${statusColor};border-radius:999px;color:#fff;display:inline-block;font-size:12px;font-weight:700;padding:6px 10px">${escaped.statusLabel}</span></p><p>${escaped.requestLabel}: <strong>${escaped.leaveType}</strong><br>${escaped.dateRange}</p><div style="background:#f8fafc;border-left:4px solid ${statusColor};margin-top:22px;padding:14px 16px"><strong>${escaped.reasonLabel}</strong><p style="margin:8px 0 0;white-space:pre-wrap">${escaped.reason}</p></div><p style="border-top:1px solid #e3e7ef;color:#64748b;font-size:13px;margin-top:28px;padding-top:16px">This is a status notification. Contact HR or the medical director if you need clarification.</p></main></body></html>`;
  const text = `${heading}\n\nHello ${job.recipientDisplayName},\n\nStatus: ${statusLabel}\n${requestLabel}: ${job.leaveTypeName}\n${job.startDate} to ${job.endDate}\n\n${reasonLabel}:\n${decisionReason}\n\nThis is a status notification. Contact HR or the medical director if you need clarification.`;

  return {
    ...deliveryFields(job),
    approveUrl: null,
    html,
    rejectUrl: null,
    reviewUrl: null,
    subject: subjectFor(job),
    text,
  };
}

function deliveryFields(
  job: ClaimedNotificationData,
): Pick<
  RenderedNotification,
  "eventType" | "id" | "leaseToken" | "recipientDisplayName" | "recipientEmail"
> {
  // Keep the delivery contract deliberately narrow. If a repository row ever
  // gains private request fields, spreading that row here must not expose them
  // to n8n or an email template by accident.
  return {
    eventType: job.eventType,
    id: job.id,
    leaseToken: job.leaseToken,
    recipientDisplayName: job.recipientDisplayName,
    recipientEmail: job.recipientEmail,
  };
}

function renderEmployeeReceipt(
  job: ClaimedRequestNotificationData,
): RenderedNotification {
  const requestLabel = requestLabelFor(job);
  const lowerRequestLabel = requestLabel.toLowerCase();
  const heading = `Your ${lowerRequestLabel} request was received`;
  const confirmation = `We received your ${lowerRequestLabel} request and sent it for review.`;
  const notice =
    "This receipt confirms submission only. It is not an approval or rejection.";

  const html = `<!doctype html><html lang="en"><body style="background:#f6f7fb;color:#172033;font-family:Arial,sans-serif;margin:0;padding:24px"><main style="background:#fff;border:1px solid #e3e7ef;border-radius:12px;margin:auto;max-width:620px;padding:28px"><p style="color:#64748b;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase">Leave Approval Workspace</p><h1 style="font-size:22px;margin:8px 0 20px">${escapeHtml(heading)}</h1><p>${escapeHtml(confirmation)}</p><p style="border-top:1px solid #e3e7ef;color:#64748b;font-size:13px;margin-top:28px;padding-top:16px">${escapeHtml(notice)}</p></main></body></html>`;
  const text = `${heading}\n\n${confirmation}\n\n${notice}`;

  return {
    ...deliveryFields(job),
    approveUrl: null,
    html,
    rejectUrl: null,
    reviewUrl: null,
    subject: subjectFor(job),
    text,
  };
}

function renderBirthdayNotification(
  job: ClaimedBirthdayNotificationData,
): RenderedNotification {
  const heading = "Happy Birthday!";
  const message =
    "Wishing you a wonderful birthday filled with happiness, health, and a great year ahead.";
  const recipient = escapeHtml(job.recipientDisplayName);
  const html = `<!doctype html><html lang="en"><body style="background:#f6f7fb;color:#172033;font-family:Arial,sans-serif;margin:0;padding:24px"><main style="background:#fff;border:1px solid #e3e7ef;border-radius:12px;margin:auto;max-width:620px;padding:28px;text-align:center"><p style="color:#64748b;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase">Leave Approval Workspace</p><div style="font-size:44px;margin:12px 0" aria-hidden="true">&#127881;</div><h1 style="font-size:26px;margin:8px 0 20px">${heading}</h1><p>Hello ${recipient},</p><p>${escapeHtml(message)}</p><p style="color:#64748b;font-size:13px;margin-top:28px">Warm wishes from everyone at Leave Approval Workspace.</p></main></body></html>`;
  const text = `${heading}\n\nHello ${job.recipientDisplayName},\n\n${message}\n\nWarm wishes from everyone at Leave Approval Workspace.`;

  return {
    ...deliveryFields(job),
    approveUrl: null,
    html,
    rejectUrl: null,
    reviewUrl: null,
    subject: "Happy Birthday from Leave Approval Workspace!",
    text,
  };
}

function confirmationUrl(appBaseUrl: string, token: string): string {
  const url = new URL("/confirm-email", appBaseUrl);
  // A fragment is intentionally used so the token is never sent in an HTTP
  // request line, Referer header, server access log, or framework route log.
  url.hash = new URLSearchParams({ token }).toString();
  return url.toString();
}

function renderAccountEmailNotification(
  job: ClaimedAccountEmailNotificationData,
  appBaseUrl: string,
): RenderedNotification {
  const recipient = escapeHtml(job.recipientDisplayName);

  if (job.eventType === "account_email_changed_alert") {
    const heading = "Your sign-in email was changed";
    const notice =
      "If you made this change, no action is needed. If you did not, contact your director immediately and ask them to revoke your sessions and reset your password.";
    const html = `<!doctype html><html lang="en"><body style="background:#f6f7fb;color:#172033;font-family:Arial,sans-serif;margin:0;padding:24px"><main style="background:#fff;border:1px solid #e3e7ef;border-radius:12px;margin:auto;max-width:620px;padding:28px"><p style="color:#64748b;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase">Account security</p><h1 style="font-size:22px;margin:8px 0 20px">${escapeHtml(heading)}</h1><p>Hello ${recipient},</p><p>The sign-in email for your account was changed after confirmation from the new address.</p><p style="border-top:1px solid #e3e7ef;color:#64748b;font-size:13px;margin-top:28px;padding-top:16px">${escapeHtml(notice)}</p></main></body></html>`;
    const text = `${heading}\n\nHello ${job.recipientDisplayName},\n\nThe sign-in email for your account was changed after confirmation from the new address.\n\n${notice}`;

    return {
      ...deliveryFields(job),
      approveUrl: null,
      html,
      rejectUrl: null,
      reviewUrl: null,
      subject: `Security alert: ${heading.toLowerCase()}`,
      text,
    };
  }

  if (!job.confirmationToken) {
    throw new Error("Email verification delivery requires a token");
  }

  const url = confirmationUrl(appBaseUrl, job.confirmationToken);
  const heading = "Confirm your new sign-in email";
  const instructions =
    "Opening the secure page does not change your address by itself. If asked to sign in, use your current (old) sign-in email; the pending confirmation will then finish automatically.";
  const notice =
    "This one-time link expires 30 minutes after the request was made. If you did not request this change, ignore this message; your current sign-in email will remain unchanged.";
  const html = `<!doctype html><html lang="en"><body style="background:#f6f7fb;color:#172033;font-family:Arial,sans-serif;margin:0;padding:24px"><main style="background:#fff;border:1px solid #e3e7ef;border-radius:12px;margin:auto;max-width:620px;padding:28px"><p style="color:#64748b;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase">Account security</p><h1 style="font-size:22px;margin:8px 0 20px">${escapeHtml(heading)}</h1><p>Hello ${recipient},</p><p>An authenticated user requested to use this address to sign in.</p><p>${escapeHtml(instructions)}</p><p style="margin:24px 0"><a href="${escapeHtml(url)}" style="background:#1d4ed8;border-radius:8px;color:#fff;display:inline-block;font-weight:700;padding:12px 18px;text-decoration:none">Review and confirm email change</a></p><p style="color:#64748b;font-size:13px">If the button does not work, copy this link into your browser:<br><span style="word-break:break-all">${escapeHtml(url)}</span></p><p style="border-top:1px solid #e3e7ef;color:#64748b;font-size:13px;margin-top:28px;padding-top:16px">${escapeHtml(notice)}</p></main></body></html>`;
  const text = `${heading}\n\nHello ${job.recipientDisplayName},\n\nAn authenticated user requested to use this address to sign in.\n\n${instructions}\n\nReview and confirm email change: ${url}\n\n${notice}`;

  return {
    ...deliveryFields(job),
    approveUrl: null,
    html,
    rejectUrl: null,
    reviewUrl: null,
    subject: heading,
    text,
  };
}

export function renderNotificationEmail(
  job: ClaimedNotificationData,
  appBaseUrl: string,
): RenderedNotification {
  if (job.eventType === "annual_leave_reminder") {
    const subject = `Annual leave anniversary approaching: ${job.employeeName}`;
    const reviewUrl = new URL(
      `/annual-leave?employee=${encodeURIComponent(job.employeeId)}`,
      appBaseUrl,
    ).toString();
    const text = `${subject}\n\nHello ${job.recipientDisplayName},\n\n${job.employeeName} (${job.departmentName}) reaches their next leave-year anniversary on ${job.anniversary}.\nLeave year starts: ${job.periodStart}\nRemaining days after approved commitments: ${job.remaining}\nApproved future leave days in this year: ${job.approvedFuture}\nPending request days (not deducted): ${job.pending}\n\nPlease plan the remaining leave and review any carryover after the anniversary. Carryover requires HR approval; balances will be checked again when approved.\n\nReview employee: ${reviewUrl}`;
    return {
      ...deliveryFields(job),
      subject,
      text,
      html: `<!doctype html><html lang="en"><body><main><h1>${escapeHtml(subject)}</h1><p style="white-space:pre-line">${escapeHtml(text)}</p><a href="${escapeHtml(reviewUrl)}">Review employee leave</a></main></body></html>`,
      reviewUrl,
      approveUrl: null,
      rejectUrl: null,
    };
  }
  if ("submissionId" in job) {
    const applicant = job.eventType === "submission_applicant_issue";
    const subject = applicant
      ? "Your submission needs a correction"
      : `Submission needs attention: ${job.employeeName}`;
    const reviewUrl = applicant
      ? null
      : new URL(
          `/submissions?id=${encodeURIComponent(job.submissionId)}`,
          appBaseUrl,
        ).toString();
    const issues = applicant
      ? job.issues.filter((issue) => issue.category === "applicant")
      : job.issues;
    const instructions = applicant
      ? "Your submission was received but has not entered approvals. Contact HR or your direct supervisor to correct the details. You do not need to submit another form."
      : "The submission is saved. HR or the medical director can correct and retry it in Submission Issues. No approval has been recorded.";
    const text = `${subject}\n\nHello ${job.recipientDisplayName},\n\n${instructions}\n\n${issues.map((issue) => `- ${issue.message}`).join("\n")}${reviewUrl ? `\n\nOpen submission: ${reviewUrl}` : ""}\n\nReference: ${job.submissionId}`;
    const html = `<!doctype html><html lang="en"><body style="font-family:Arial,sans-serif;background:#f6f7fb;color:#172033;padding:24px"><main style="background:white;max-width:620px;margin:auto;padding:28px;border-radius:12px"><h1 style="font-size:22px">${escapeHtml(subject)}</h1><p>Hello ${escapeHtml(job.recipientDisplayName)},</p><p>${escapeHtml(instructions)}</p><ul>${issues.map((issue) => `<li>${escapeHtml(issue.message)}</li>`).join("")}</ul>${reviewUrl ? `<p><a href="${escapeHtml(reviewUrl)}">Open Submission Issues</a></p>` : ""}<p style="font-size:12px;color:#64748b">Reference: ${escapeHtml(job.submissionId)}</p></main></body></html>`;
    return {
      ...deliveryFields(job),
      subject,
      text,
      html,
      reviewUrl,
      approveUrl: null,
      rejectUrl: null,
    };
  }
  if (isAccountEmailNotification(job)) {
    return renderAccountEmailNotification(job, appBaseUrl);
  }

  if (isBirthdayNotification(job)) {
    return renderBirthdayNotification(job);
  }

  if (isEmployeeDecisionNotification(job)) {
    return renderEmployeeDecision(job);
  }

  if (job.eventType === "employee_receipt") {
    return renderEmployeeReceipt(job);
  }

  const reviewUrl = requestUrl(appBaseUrl, job.leaveRequestId);
  const requestLabel = requestLabelFor(job);
  const requestArticle = requestLabel === "Excuse" ? "An" : "A";
  const canDecide =
    job.eventType === "manager_review" ||
    job.eventType === "hr_review" ||
    job.eventType === "director_review";
  const approveUrl = canDecide
    ? requestUrl(appBaseUrl, job.leaveRequestId, "approve")
    : null;
  const rejectUrl = canDecide
    ? requestUrl(appBaseUrl, job.leaveRequestId, "reject")
    : null;
  const heading =
    job.eventType === "director_review"
      ? `${requestArticle} ${requestLabel.toLowerCase()} request is ready for final approval`
      : job.eventType === "hr_review"
        ? `${requestArticle} ${requestLabel.toLowerCase()} request is ready for HR balance review`
        : job.eventType === "director_submission_notice"
          ? `${requestArticle} ${requestLabel.toLowerCase()} request was submitted and supervisor review is pending`
          : job.eventType === "unassigned_hr_review"
            ? `${requestArticle} ${requestLabel.toLowerCase()} request is waiting for an HR manager`
            : job.eventType === "unassigned_request"
              ? `${requestArticle} ${requestLabel.toLowerCase()} request needs a direct supervisor assignment`
              : `${requestArticle} ${requestLabel.toLowerCase()} request is ready for direct supervisor review`;
  const escaped = {
    department: escapeHtml(job.departmentName),
    employee: escapeHtml(job.employeeName),
    end: escapeHtml(job.endDate),
    heading: escapeHtml(heading),
    leaveType: escapeHtml(job.leaveTypeName),
    recipient: escapeHtml(job.recipientDisplayName),
    start: escapeHtml(job.startDate),
  };
  const buttons = canDecide
    ? `<p style="margin:24px 0 12px"><a href="${escapeHtml(approveUrl!)}" style="background:#166534;border-radius:8px;color:#fff;display:inline-block;font-weight:700;margin-right:8px;padding:12px 18px;text-decoration:none">Review approval</a><a href="${escapeHtml(rejectUrl!)}" style="background:#991b1b;border-radius:8px;color:#fff;display:inline-block;font-weight:700;padding:12px 18px;text-decoration:none">Review rejection</a></p>`
    : "";
  const securityNotice =
    job.eventType === "director_submission_notice"
      ? "This is a notification only. Direct supervisor and HR reviews must finish before final medical-director approval. Open the secure application to view details you are authorized to access."
      : canDecide
        ? "These links only open the authenticated review screen. No decision is recorded until you sign in and confirm it. Rejection requires a note."
        : job.eventType === "unassigned_hr_review"
          ? "Create or reactivate an HR Manager account so the required balance or eligibility review can be completed. No decision is recorded from this email."
          : "Open the secure application to view details you are authorized to access and assign a direct supervisor. No decision is recorded from this email.";
  const escapedSecurityNotice = escapeHtml(securityNotice);

  const html = `<!doctype html><html lang="en"><body style="background:#f6f7fb;color:#172033;font-family:Arial,sans-serif;margin:0;padding:24px"><main style="background:#fff;border:1px solid #e3e7ef;border-radius:12px;margin:auto;max-width:620px;padding:28px"><p style="color:#64748b;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase">Leave Approval Workspace</p><h1 style="font-size:22px;margin:8px 0 20px">${escaped.heading}</h1><p>Hello ${escaped.recipient},</p><p><strong>${escaped.employee}</strong> &middot; ${escaped.department}<br>${requestLabel}: ${escaped.leaveType}<br>${escaped.start} to ${escaped.end}</p>${buttons}<p><a href="${escapeHtml(reviewUrl)}">Open the secure request details</a></p><p style="border-top:1px solid #e3e7ef;color:#64748b;font-size:13px;margin-top:28px;padding-top:16px">${escapedSecurityNotice}</p></main></body></html>`;

  const actionText = canDecide
    ? `\nReview approval: ${approveUrl}\nReview rejection: ${rejectUrl}`
    : "";
  const text = `${heading}\n\nHello ${job.recipientDisplayName},\n\n${job.employeeName} - ${job.departmentName}\n${requestLabel}: ${job.leaveTypeName}\n${job.startDate} to ${job.endDate}${actionText}\nOpen secure details: ${reviewUrl}\n\n${securityNotice}`;

  return {
    ...deliveryFields(job),
    approveUrl,
    html,
    rejectUrl,
    reviewUrl,
    subject: subjectFor(job),
    text,
  };
}
