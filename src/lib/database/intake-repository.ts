import { createHash } from "node:crypto";
import { readBatch } from "@/lib/database/read-batch";

import type {
  PostgresClient,
  PostgresTransaction,
} from "@/lib/database/postgres";
import { storeLeaveRequestInTransaction } from "@/lib/database/postgres-leave-request-repository";
import type { AuthUser } from "@/lib/domain/auth";
import { normalizeEmployeeAlias } from "@/lib/domain/employee";
import type {
  FormValues,
  IntakeEnvelope,
  SubmissionAction,
  SubmissionDetail,
  SubmissionEvent,
  SubmissionIssue,
  SubmissionNotificationStatus,
  SubmissionQuery,
  SubmissionRecord,
} from "@/lib/domain/intake";
import {
  intakeDepartment,
  intakeRequestKind,
  normalizeIntakeSubmission,
  validApplicantEmail,
  type IntakeDateOrder,
} from "@/lib/domain/intake-normalization";

type Sql = PostgresClient | PostgresTransaction;
type Actor = Pick<AuthUser, "id" | "displayName" | "role">;
interface Source {
  id: string;
  name: string;
  spreadsheet_id: string;
  worksheet_id: string;
  source_kind: string;
  header_row: number;
  first_row: number;
  next_row: number;
  is_active: boolean;
  intake_mode: "rows" | "trigger";
}
interface ProcessingRow extends SubmissionRecord {
  source_kind: string;
  date_order: IntakeDateOrder;
}
interface EmployeeMatch {
  id: string;
  email: string | null;
  department_code: string;
  name_matches: boolean;
  email_matches: boolean;
}

export class IntakeError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

function hashValues(fields: FormValues): string {
  return createHash("sha256")
    .update(
      JSON.stringify(
        Object.fromEntries(
          Object.entries(fields).sort(([a], [b]) => a.localeCompare(b)),
        ),
      ),
    )
    .digest("hex");
}

export async function getIntakeCheckpoint(sql: Sql, sourceId: string) {
  const [source] = await sql<
    Source[]
  >`select * from public.intake_sources where id = ${sourceId} and is_active`;
  if (!source)
    throw new IntakeError(
      404,
      "UNKNOWN_SOURCE",
      "The intake source is missing or disabled",
    );
  if (source.intake_mode !== "rows")
    throw new IntakeError(
      409,
      "SOURCE_MODE_MISMATCH",
      "Trigger sources do not have a physical row checkpoint",
    );
  return {
    sourceId: source.id,
    spreadsheetId: source.spreadsheet_id,
    worksheetId: source.worksheet_id,
    headerRow: source.header_row,
    nextRow: source.next_row,
    sourceKind: source.source_kind,
  };
}

export async function receiveSubmission(
  sql: PostgresClient,
  envelope: IntakeEnvelope,
): Promise<{
  submissionId: string;
  state: string;
  requestId: string | null;
  replay: boolean;
}> {
  return sql.begin(async (tx) => {
    const [source] = await tx<
      Source[]
    >`select * from public.intake_sources where id = ${envelope.sourceId} and is_active for update`;
    if (!source)
      throw new IntakeError(
        404,
        "UNKNOWN_SOURCE",
        "The intake source is missing or disabled",
      );
    const isTrigger = envelope.rowNumber === undefined;
    if (isTrigger !== (source.intake_mode === "trigger"))
      throw new IntakeError(
        409,
        "SOURCE_MODE_MISMATCH",
        "The receipt must match the source's configured intake mode",
      );
    if (
      envelope.rowNumber !== undefined &&
      envelope.rowNumber < source.first_row
    )
      throw new IntakeError(
        409,
        "BEFORE_CUTOVER",
        "This row precedes the source's configured starting row",
      );
    const hash = hashValues(envelope.fields);
    const inserted = await tx<Array<{ id: string }>>`
      insert into public.intake_submissions (source_id, row_number, trigger_key, original_values, original_hash, current_values, request_kind)
      values (${source.id}, ${envelope.rowNumber ?? null}, ${isTrigger ? hash : null}, ${tx.json(envelope.fields)}, ${hash}, ${tx.json(envelope.fields)}, ${intakeRequestKind(envelope.fields.requestKind, source.source_kind)})
      on conflict do nothing returning id`;
    const [receipt] = await tx<
      Array<{
        id: string;
        state: string;
        original_hash: string;
        request_id: string | null;
      }>
    >`
      select id, state, original_hash, request_id from public.intake_submissions where source_id = ${source.id}
        and ((${isTrigger} and trigger_key = ${hash}) or (not ${isTrigger} and row_number = ${envelope.rowNumber ?? null}))`;
    if (!receipt || receipt.original_hash !== hash)
      throw new IntakeError(
        409,
        "SOURCE_ROW_CHANGED",
        "This source row was already received with different values. Correct the saved submission in the app.",
      );
    if (inserted.length)
      await tx`insert into public.intake_submission_events (submission_id, action, actor_name) values (${receipt.id}, 'received', 'Form intake')`;
    // Move only across a contiguous run of durable receipts, never merely to the largest row seen.
    const [boundary] = isTrigger
      ? []
      : await tx<Array<{ next_row: number }>>`
      select coalesce((select min(s.row_number + 1) from public.intake_submissions s
        where s.source_id = ${source.id} and s.row_number >= ${source.next_row}
          and not exists (select 1 from public.intake_submissions following where following.source_id = s.source_id and following.row_number = s.row_number + 1)), ${source.next_row}) as next_row
      where exists (select 1 from public.intake_submissions where source_id = ${source.id} and row_number = ${source.next_row})`;
    if (boundary)
      await tx`update public.intake_sources set next_row = ${boundary.next_row} where id = ${source.id}`;
    return {
      submissionId: receipt.id,
      state: receipt.state,
      requestId: receipt.request_id,
      replay: !inserted.length,
    };
  });
}

async function resolveIdentity(tx: PostgresTransaction, values: FormValues) {
  const department = intakeDepartment(values);
  const name = (values.employeeName ?? "").trim();
  const alias = normalizeEmployeeAlias(name);
  const email = validApplicantEmail(values.employeeEmail);
  const matches = await tx<EmployeeMatch[]>`
    select e.id, e.email, coalesce(requested.code, e.department_code) as department_code,
      (lower(trim(e.display_name)) = lower(${name}) or exists (select 1 from public.employee_aliases a where a.employee_id = e.id and a.normalized_alias = ${alias})) as name_matches,
      coalesce(lower(e.email) = ${email}, false) as email_matches
    from public.employees e
    join public.departments primary_department on primary_department.code = e.department_code and primary_department.is_active
    left join public.employee_department_memberships m on m.employee_id = e.id and m.department_code = ${department ?? ""}
    left join public.departments requested on requested.code = m.department_code and requested.is_active
    where e.is_active and (
      lower(e.email) = ${email}
      or ((lower(trim(e.display_name)) = lower(${name}) or exists (select 1 from public.employee_aliases a where a.employee_id = e.id and a.normalized_alias = ${alias}))
        and (${department ?? null}::text is null or m.employee_id is not null))
    ) limit 10`;
  const names = matches.filter((row) => row.name_matches);
  const emails = matches.filter((row) => row.email_matches);
  const conflicting =
    names.length > 1 ||
    emails.length > 1 ||
    (names.length === 1 &&
      emails.length === 1 &&
      names[0]!.id !== emails[0]!.id);
  const employee = conflicting ? null : (names[0] ?? emails[0] ?? null);
  // An email alone cannot disambiguate contradictory identities.
  const trustedEmail = employee
    ? validApplicantEmail(employee.email ?? undefined)
    : null;
  const effectiveDepartment = employee?.department_code ?? department;
  const [manager] = await tx<Array<{ id: string }>>`
    select u.id from public.users u where u.is_active and u.role = 'manager'
      and (lower(u.email) = ${validApplicantEmail(values.supervisorEmail)} or exists (
        select 1 from public.department_manager_assignments a where a.manager_user_id = u.id and a.department_code = ${effectiveDepartment ?? ""}
      )) order by (lower(u.email) = ${validApplicantEmail(values.supervisorEmail)}) desc nulls last, u.id limit 1`;
  return {
    employee,
    trustedEmail,
    department: effectiveDepartment,
    supervisorId: manager?.id ?? null,
    conflicting,
  };
}

async function queueIssueNotifications(
  tx: PostgresTransaction,
  submission: ProcessingRow,
): Promise<void> {
  if (submission.state !== "needs_attention") return;
  await tx`
    insert into public.notification_outbox (event_key, event_type, intake_submission_id, intake_version, recipient_user_id, recipient_email, recipient_display_name)
    select 'intake:' || ${submission.id} || ':' || ${submission.version}::text || ':staff:' || u.id,
      'submission_staff_issue', ${submission.id}, ${submission.version}, u.id, lower(u.email), u.display_name
    from public.users u where u.is_active and (u.role in ('director', 'hr_manager'))
    on conflict (event_key) do nothing`;
  if (submission.category === "applicant" && submission.applicant_email)
    await tx`
    insert into public.notification_outbox (event_key, event_type, intake_submission_id, intake_version, recipient_email, recipient_display_name)
    values (${"intake:" + submission.id + ":" + submission.version + ":applicant"}, 'submission_applicant_issue', ${submission.id}, ${submission.version}, ${submission.applicant_email}, ${(submission.current_values.employeeName || "Applicant").trim().slice(0, 200) || "Applicant"})
    on conflict (event_key) do nothing`;
}

async function processLocked(
  tx: PostgresTransaction,
  row: ProcessingRow,
): Promise<ProcessingRow> {
  const issues: SubmissionIssue[] = [];
  let requestId: string | null = null;
  let identity: Awaited<ReturnType<typeof resolveIdentity>> | undefined;
  let kind = intakeRequestKind(row.current_values.requestKind, row.source_kind);
  try {
    await tx.savepoint(async (work) => {
      identity = await resolveIdentity(work, row.current_values);
      const normalized = normalizeIntakeSubmission(row.current_values, {
        sourceKind: row.source_kind,
        dateOrder: row.date_order,
        externalId: `intake:${row.id}`,
        ...(identity.department ? { departmentCode: identity.department } : {}),
      });
      kind = normalized.kind;
      issues.push(...normalized.issues);
      if (identity.conflicting)
        issues.push({
          field: "employeeName",
          code: "AMBIGUOUS_EMPLOYEE",
          category: "applicant",
          message:
            "The name and email do not identify one employee. HR must confirm the applicant.",
        });
      if (
        identity.trustedEmail &&
        validApplicantEmail(row.current_values.employeeEmail) &&
        identity.trustedEmail !==
          validApplicantEmail(row.current_values.employeeEmail) &&
        !row.email_confirmed
      )
        issues.push({
          field: "employeeEmail",
          code: "EMAIL_MISMATCH",
          category: "applicant",
          message:
            "This email differs from the identified employee's roster address. HR must correct or confirm it.",
        });
      if (issues.length || !normalized.payload) return;
      const result = await storeLeaveRequestInTransaction(
        work,
        normalized.payload,
      );
      if (result.kind === "created" || result.kind === "replay") {
        requestId = result.request.id;
        return;
      }
      if (result.kind === "timing_invalid") {
        issues.push(
          ...result.issues.map((issue) => ({
            ...issue,
            category: "applicant" as const,
            code: "INVALID_TIMING",
          })),
        );
        return;
      }
      const messages: Record<
        string,
        [string, string, SubmissionIssue["category"]]
      > = {
        unknown_department: [
          "departmentCode",
          "The department is missing or inactive. HR must check the roster and routing.",
          "configuration",
        ],
        unknown_employee: [
          "employeeName",
          "No active roster employee matches the submission. HR must confirm the name, email, and department.",
          "configuration",
        ],
        unknown_leave_type: [
          "leaveType",
          "This leave or excuse type is not configured as active.",
          "configuration",
        ],
        unknown_leave_category: [
          "leaveCategory",
          "Choose an active leave category.",
          "applicant",
        ],
        annual_schedule_required: [
          "startDate",
          "The employee needs a work schedule before annual leave can be processed.",
          "configuration",
        ],
        annual_no_chargeable_days: [
          "startDate",
          "This annual leave interval contains no scheduled working days.",
          "applicant",
        ],
        annual_leave_requires_full_day: [
          "leaveType",
          "Annual leave must use Full day.",
          "applicant",
        ],
        conflict: [
          "requestKind",
          "A request already exists with conflicting content. Contact the medical director.",
          "configuration",
        ],
      };
      const [field, message, category] = messages[result.kind]!;
      issues.push({
        field,
        message,
        category,
        code: result.kind.toUpperCase(),
      });
    });
  } catch {
    // The savepoint rolls back any approval/outbox writes before scheduling a retry.
    requestId = null;
    issues.length = 0;
    issues.push({
      field: "$",
      code: "PROCESSING_UNAVAILABLE",
      category: "technical",
      message:
        "Processing is temporarily unavailable. The submission is saved and will be retried.",
    });
  }
  const attempts = row.attempts + 1;
  const category = issues.some((issue) => issue.category === "technical")
    ? "technical"
    : issues.some((issue) => issue.category === "applicant")
      ? "applicant"
      : issues.length
        ? "configuration"
        : null;
  const state = requestId
    ? "processed"
    : category === "technical" && attempts < 8
      ? "retry_pending"
      : "needs_attention";
  const retryDelay = Math.min(30, 2 ** Math.min(attempts - 1, 5));
  const submittedEmail = validApplicantEmail(row.current_values.employeeEmail);
  const applicantEmail = identity?.conflicting
    ? null
    : row.email_confirmed
      ? submittedEmail
      : (identity?.trustedEmail ?? submittedEmail);
  const [updated] = await tx<ProcessingRow[]>`
    update public.intake_submissions set state = ${state}, request_kind = ${kind}, category = ${category}, issues = ${tx.json(issues)},
      assigned_supervisor_id = ${identity ? identity.supervisorId : row.assigned_supervisor_id}, employee_id = ${identity ? (identity.employee?.id ?? null) : row.employee_id},
      applicant_email = ${applicantEmail}, request_id = ${requestId}, attempts = ${attempts}, version = version + 1,
      next_attempt_at = case when ${state} = 'retry_pending' then now() + make_interval(mins => ${retryDelay}) else null end, updated_at = now()
    where id = ${row.id} returning *`;
  if (!updated) throw new Error("Submission disappeared during processing");
  await tx`insert into public.intake_submission_events (submission_id, action, actor_name, issues)
    values (${row.id}, ${state}, 'Application', ${tx.json(issues)})`;
  await tx`update public.notification_outbox set status = 'cancelled', last_error = 'Submission changed before delivery', lease_expires_at = null
    where intake_submission_id = ${row.id} and status = 'queued' and intake_version <> ${updated.version}`;
  await queueIssueNotifications(tx, updated);
  return updated;
}

export async function processIntakeSubmissions(
  sql: PostgresClient,
  options: { id?: string; limit?: number } = {},
): Promise<
  Array<{ submissionId: string; state: string; requestId: string | null }>
> {
  const outcomes: Array<{
    submissionId: string;
    state: string;
    requestId: string | null;
  }> = [];
  for (
    let index = 0;
    index < (options.id ? 1 : (options.limit ?? 25));
    index++
  ) {
    const outcome = await sql.begin(async (tx) => {
      const [row] = await tx<ProcessingRow[]>`
        select s.*, source.source_kind, source.date_order from public.intake_submissions s join public.intake_sources source on source.id = s.source_id
        where s.state in ('received', 'retry_pending') and (s.next_attempt_at is null or s.next_attempt_at <= now())
          and (${options.id ?? null}::uuid is null or s.id = ${options.id ?? null}::uuid)
        order by s.created_at, s.id limit 1 for update of s skip locked`;
      if (!row) return null;
      const result = await processLocked(tx, row);
      return {
        submissionId: result.id,
        state: result.state,
        requestId: result.request_id,
      };
    });
    if (!outcome) break;
    outcomes.push(outcome);
  }
  return outcomes;
}

function assertReader(actor: Actor) {
  if (!["hr_manager", "director"].includes(actor.role))
    throw new IntakeError(403, "FORBIDDEN", "Access denied");
}

export async function listSubmissions(
  sql: Sql,
  actor: Actor,
  query: SubmissionQuery,
) {
  assertReader(actor);
  const scope =
    actor.role === "manager"
      ? sql`s.assigned_supervisor_id = ${actor.id}`
      : sql`true`;
  const status =
    query.state === "all"
      ? sql`true`
      : query.state === "open"
        ? sql`s.state in ('received','retry_pending','needs_attention')`
        : sql`s.state = ${query.state}`;
  const filter = sql`${scope} and ${status} and (${query.kind ?? null}::text is null or s.request_kind = ${query.kind ?? null})
    and (${query.category ?? null}::text is null or s.category = ${query.category ?? null})
    and (${query.search} = '' or position(lower(${query.search}) in lower(coalesce(s.current_values->>'employeeName', '') || ' ' || coalesce(s.current_values->>'employeeEmail', ''))) > 0)`;
  const rowsRead = sql<
    SubmissionRecord[]
  >`select s.*, source.name as source_name from public.intake_submissions s
    join public.intake_sources source on source.id = s.source_id where ${filter} order by s.created_at desc, s.id limit ${query.limit} offset ${query.offset}`;
  const countRead = sql<
    Array<{ total: number }>
  >`select count(*)::integer as total from public.intake_submissions s where ${filter}`;
  const [rows, [count]] = await readBatch([() => rowsRead, () => countRead]);
  // List responses deliberately omit original/private form contents.
  return {
    submissions: rows.map((row) => ({
      id: row.id,
      source_name: row.source_name,
      row_number: row.row_number,
      employeeName: row.current_values.employeeName ?? "Unknown applicant",
      request_kind: row.request_kind,
      state: row.state,
      category: row.category,
      issues: row.issues,
      applicant_email: row.applicant_email,
      created_at: row.created_at,
      request_id: row.request_id,
    })),
    total: count?.total ?? 0,
  };
}

export async function submissionSummary(sql: Sql, actor: Actor) {
  assertReader(actor);
  const [row] = await sql<
    Array<{
      open: number;
      needs_attention: number;
      retry_pending: number;
      received: number;
    }>
  >`
    select count(*)::integer as open, count(*) filter (where state = 'needs_attention')::integer as needs_attention,
      count(*) filter (where state = 'retry_pending')::integer as retry_pending, count(*) filter (where state = 'received')::integer as received
    from public.intake_submissions where state in ('received','retry_pending','needs_attention') and (${actor.role} <> 'manager' or assigned_supervisor_id = ${actor.id})`;
  return row!;
}

export async function getSubmissionDetail(
  sql: Sql,
  actor: Actor,
  id: string,
): Promise<SubmissionDetail> {
  assertReader(actor);
  const [row] = await sql<
    Array<
      SubmissionRecord &
        Pick<SubmissionDetail, "date_order" | "matched_employee">
    >
  >`select s.*, source.name as source_name, source.date_order,
    case when e.id is null then null else json_build_object('name', e.display_name, 'email', e.email, 'departmentCode', e.department_code) end as matched_employee
    from public.intake_submissions s
    join public.intake_sources source on source.id = s.source_id
    left join public.employees e on e.id = s.employee_id and e.is_active
    where s.id = ${id}::uuid and (${actor.role} <> 'manager' or s.assigned_supervisor_id = ${actor.id})`;
  if (!row) throw new IntakeError(404, "NOT_FOUND", "Submission not found");
  const eventsRead = sql<
    SubmissionEvent[]
  >`select id::text, action, actor_name, note, changes, issues, created_at from public.intake_submission_events where submission_id = ${id}::uuid order by id`;
  const notificationsRead = sql<
    SubmissionNotificationStatus[]
  >`select event_type, recipient_email, status, attempts, sent_at from public.notification_outbox where intake_submission_id = ${id}::uuid order by created_at`;
  const [events, notifications] = await readBatch([
    () => eventsRead,
    () => notificationsRead,
  ]);
  return { ...row, events, notifications };
}

export async function actOnSubmission(
  sql: PostgresClient,
  actor: Actor,
  id: string,
  input: SubmissionAction,
) {
  if (!["hr_manager", "director"].includes(actor.role))
    throw new IntakeError(
      403,
      "FORBIDDEN",
      "Only HR and the medical director may correct submissions",
    );
  await sql.begin(async (tx) => {
    const [row] = await tx<
      ProcessingRow[]
    >`select s.*, source.source_kind, source.date_order from public.intake_submissions s join public.intake_sources source on source.id = s.source_id where s.id = ${id}::uuid for update of s`;
    if (!row) throw new IntakeError(404, "NOT_FOUND", "Submission not found");
    if (row.version !== input.version)
      throw new IntakeError(
        409,
        "STALE_VERSION",
        "This submission changed. Reload before saving.",
      );
    if (["processed", "dismissed"].includes(row.state))
      throw new IntakeError(
        409,
        "ALREADY_RESOLVED",
        "This submission is already resolved",
      );
    const fields: FormValues = { ...row.current_values, ...input.fields };
    const emailChanged =
      fields.employeeEmail !== row.current_values.employeeEmail ||
      fields.employeeName !== row.current_values.employeeName ||
      fields.departmentCode !== row.current_values.departmentCode;
    const confirmed =
      input.confirmEmail || (!emailChanged && row.email_confirmed);
    if (confirmed && !validApplicantEmail(fields.employeeEmail))
      throw new IntakeError(
        422,
        "INVALID_EMAIL",
        "An email must have valid formatting before it can be confirmed",
      );
    const changes = Object.fromEntries(
      Object.entries(fields)
        .filter(
          ([key, value]) =>
            value !== row.current_values[key as keyof FormValues],
        )
        .map(([key, value]) => [
          key,
          {
            before: row.current_values[key as keyof FormValues] ?? "",
            after: value ?? "",
          },
        ]),
    );
    await tx`insert into public.intake_submission_events (submission_id, action, actor_user_id, actor_name, note, changes)
      values (${id}, ${input.confirmEmail ? "correct_retry_email_confirmed" : input.action}, ${actor.id}, ${actor.displayName}, ${input.note}, ${tx.json(changes)})`;
    if (input.action === "dismiss") {
      await tx`update public.intake_submissions set state = 'dismissed', version = version + 1, next_attempt_at = null, updated_at = now() where id = ${id}`;
      await tx`update public.notification_outbox set status = 'cancelled', lease_expires_at = null, last_error = 'Submission dismissed' where intake_submission_id = ${id} and status = 'queued'`;
    } else {
      await tx`update public.intake_submissions set current_values = ${tx.json(fields)}, email_confirmed = ${confirmed}, attempts = 0 where id = ${id}`;
      await processLocked(tx, {
        ...row,
        current_values: fields,
        email_confirmed: confirmed,
        attempts: 0,
      });
    }
  });
  return getSubmissionDetail(sql, actor, id);
}
