import "server-only";
import { isServiceLeaveEnabled } from "@/lib/config/service-leave";

import { deriveEmailChangeToken } from "@/lib/auth/email-change-token";
import { getPostgresClient } from "@/lib/database/postgres";
import type {
  ClaimedNotificationData,
  ClaimedSubmissionNotificationData,
  NotificationEventType,
  NotificationRequestKind,
} from "@/lib/integrations/notification-email";

interface ClaimedNotificationRow {
  approval_cycle: number | null;
  department_name: string | null;
  decision_reason: string | null;
  email_change_new_email: string | null;
  email_change_request_id: string | null;
  email_change_user_id: string | null;
  employee_name: string | null;
  end_date: string | null;
  event_type: Exclude<
    NotificationEventType,
    | "submission_staff_issue"
    | "submission_applicant_issue"
    | "annual_leave_reminder"
  >;
  id: string;
  leave_type_name: string | null;
  leave_request_id: string | null;
  lease_token: string;
  recipient_display_name: string;
  recipient_email: string;
  request_kind: NotificationRequestKind | null;
  request_version: number | null;
  start_date: string | null;
}

export async function claimNotificationJobs(input: {
  emailChangeTokenSecret: string;
  leaseSeconds: number;
  limit: number;
  workerId: string;
}): Promise<ClaimedNotificationData[]> {
  const sql = await getPostgresClient();
  await sql`select public.enqueue_employee_birthday_notifications()`;
  if (isServiceLeaveEnabled())
    await sql`select public.enqueue_service_leave_reminders()`;
  const rows = await sql<ClaimedNotificationRow[]>`
    select
      claimed.id::text,
      claimed.lease_token::text,
      claimed.event_type,
      claimed.recipient_email,
      claimed.recipient_display_name,
      claimed.leave_request_id,
      claimed.approval_cycle,
      claimed.request_version,
      claimed.request_kind,
      claimed.employee_name,
      claimed.department_name,
      claimed.decision_reason,
      claimed.leave_type_name,
      claimed.start_date::text,
      claimed.end_date::text,
      claimed.email_change_request_id::text,
      claimed.email_change_user_id,
      claimed.email_change_new_email
    from public.claim_email_notification_jobs(
      ${input.limit},
      ${input.workerId},
      ${input.leaseSeconds}
    ) claimed
  `;

  const jobs = rows.map((row): ClaimedNotificationData => {
    if (row.event_type === "employee_birthday") {
      return {
        eventType: row.event_type,
        id: row.id,
        leaseToken: row.lease_token,
        recipientDisplayName: row.recipient_display_name,
        recipientEmail: row.recipient_email,
      };
    }

    if (
      row.event_type === "account_email_verification" ||
      row.event_type === "account_email_changed_alert"
    ) {
      if (
        !row.email_change_request_id ||
        !row.email_change_user_id ||
        !row.email_change_new_email
      ) {
        throw new Error("Claimed account notification is incomplete");
      }

      return {
        confirmationToken:
          row.event_type === "account_email_verification"
            ? deriveEmailChangeToken(
                {
                  newEmail: row.email_change_new_email,
                  requestId: row.email_change_request_id,
                  userId: row.email_change_user_id,
                },
                input.emailChangeTokenSecret,
              )
            : null,
        eventType: row.event_type,
        id: row.id,
        leaseToken: row.lease_token,
        recipientDisplayName: row.recipient_display_name,
        recipientEmail: row.recipient_email,
      };
    }

    if (
      row.approval_cycle === null ||
      !row.department_name ||
      !row.employee_name ||
      !row.end_date ||
      !row.leave_type_name ||
      !row.leave_request_id ||
      !row.request_kind ||
      row.request_version === null ||
      !row.start_date
    ) {
      throw new Error("Claimed request notification is incomplete");
    }

    const requestFields = {
      approvalCycle: row.approval_cycle,
      departmentName: row.department_name,
      employeeName: row.employee_name,
      endDate: row.end_date,
      id: row.id,
      leaveRequestId: row.leave_request_id,
      leaveTypeName: row.leave_type_name,
      leaseToken: row.lease_token,
      recipientDisplayName: row.recipient_display_name,
      recipientEmail: row.recipient_email,
      requestKind: row.request_kind,
      requestVersion: row.request_version,
      startDate: row.start_date,
    };

    if (
      row.event_type === "employee_approved" ||
      row.event_type === "employee_cancelled" ||
      row.event_type === "employee_rejected"
    ) {
      return {
        ...requestFields,
        decisionReason: row.decision_reason,
        eventType: row.event_type,
      };
    }

    return {
      ...requestFields,
      eventType: row.event_type,
    };
  });
  if (isServiceLeaveEnabled() && jobs.length < input.limit) {
    const reminders = await sql`
      select j.id::text,j.lease_token::text,j.recipient_display_name,j.recipient_email,p.employee_id,e.display_name as employee_name,d.name as department_name,p.starts_on::text,p.ends_on::text,
        p.entitlement + coalesce((select sum(l.days) from public.service_leave_ledger l where l.period_id=p.id),0)::int as remaining,
        (select count(*)::int from public.annual_leave_request_dates a join public.leave_requests r on r.id=a.leave_request_id and r.approval_cycle=a.approval_cycle where a.employee_id=p.employee_id and r.status='pending' and a.leave_date>=p.starts_on and a.leave_date<p.ends_on) as pending,
        (select count(*)::int from public.annual_leave_request_dates a join public.leave_requests r on r.id=a.leave_request_id and r.approval_cycle=a.approval_cycle where a.employee_id=p.employee_id and r.status='approved' and a.leave_date>=greatest(p.starts_on,(now() at time zone 'Asia/Riyadh')::date) and a.leave_date<p.ends_on) as approved_future
      from public.claim_service_leave_reminders(${input.limit - jobs.length},${input.workerId},${input.leaseSeconds}) j
      join public.service_leave_periods p on p.id=j.service_period_id join public.employees e on e.id=p.employee_id join public.departments d on d.code=e.department_code`;
    for (const r of reminders)
      jobs.push({
        eventType: "annual_leave_reminder",
        id: r.id,
        leaseToken: r.lease_token,
        recipientDisplayName: r.recipient_display_name,
        recipientEmail: r.recipient_email,
        employeeId: r.employee_id,
        employeeName: r.employee_name,
        departmentName: r.department_name,
        periodStart: r.starts_on,
        anniversary: r.ends_on,
        remaining: r.remaining,
        pending: r.pending,
        approvedFuture: r.approved_future,
      });
  }
  if (jobs.length < input.limit) {
    const intakeRows = await sql<
      Array<{
        id: string;
        lease_token: string;
        event_type: ClaimedSubmissionNotificationData["eventType"];
        recipient_email: string;
        recipient_display_name: string;
        intake_submission_id: string;
        employee_name: string;
        issues: ClaimedSubmissionNotificationData["issues"];
      }>
    >`
      select job.id::text, job.lease_token::text, job.event_type, job.recipient_email, job.recipient_display_name,
        job.intake_submission_id::text, coalesce(s.current_values->>'employeeName', 'Applicant') as employee_name, s.issues
      from public.claim_intake_notification_jobs(${input.limit - jobs.length}, ${input.workerId}, ${input.leaseSeconds}) job
      join public.intake_submissions s on s.id = job.intake_submission_id`;
    jobs.push(
      ...intakeRows.map((row): ClaimedSubmissionNotificationData => ({
        id: row.id,
        leaseToken: row.lease_token,
        eventType: row.event_type,
        recipientEmail: row.recipient_email,
        recipientDisplayName: row.recipient_display_name,
        submissionId: row.intake_submission_id,
        employeeName: row.employee_name,
        issues: row.issues,
      })),
    );
  }
  return jobs;
}

export async function acknowledgeNotificationJob(input: {
  id: string;
  leaseToken: string;
  providerMessageId?: string | null;
}): Promise<boolean> {
  const sql = await getPostgresClient();
  const [row] = await sql<{ acknowledged: boolean }[]>`
    select public.ack_email_notification_job(
      ${input.id}::uuid,
      ${input.leaseToken}::uuid,
      ${input.providerMessageId ?? null}
    ) as acknowledged
  `;
  return row?.acknowledged === true;
}
