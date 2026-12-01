import { createHash, randomUUID } from "node:crypto";

import type {
  PostgresClient,
  PostgresTransaction,
} from "@/lib/database/postgres";
import type {
  RequestSubmission,
  StoredLeaveRequest,
  StoreLeaveRequestResult,
} from "@/lib/database/leave-request-repository";
import {
  calculateAnnualLeaveSnapshotPostgres,
  insertAnnualLeaveSnapshotPostgres,
} from "@/lib/database/postgres-annual-leave-repository";
import { insertExcuseRequestSnapshotPostgres } from "@/lib/database/postgres-excuse-balance-repository";
import { normalizeEmployeeAlias } from "@/lib/domain/employee";
import {
  matchDoctorName,
  type DoctorNameCandidate,
} from "@/lib/domain/doctor-schedule";
import { validateLeaveTiming } from "@/lib/domain/leave-request";

interface ReferenceRow {
  duration_minutes: number | null;
  is_active: boolean;
  timing_mode: "full_day" | "timed";
}

interface StoredRow {
  approval_cycle: number;
  approval_mode: "manager_one_step" | "supervisor_then_director";
  created_at: Date | string;
  department_code: string;
  document_url: string | null;
  employee_email: string;
  employee_id: string | null;
  employee_name: string;
  end_date: Date | string;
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
  start_date: Date | string;
  start_time: string | null;
  status: string;
  submitted_at: Date | string;
  supervisor_email: string | null;
  version: number;
}

interface ResolvedEmployee {
  departmentCode: string;
  id: string;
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

function mapStoredRequest(row: StoredRow): StoredLeaveRequest {
  return {
    approvalCycle: row.approval_cycle,
    approvalMode: row.approval_mode,
    createdAt: asIso(row.created_at),
    departmentCode: row.department_code,
    documentUrl: row.document_url,
    employeeEmail: row.employee_email,
    employeeId: row.employee_id,
    employeeName: row.employee_name,
    endDate: asDate(row.end_date),
    endTime: asTime(row.end_time),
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
    startDate: asDate(row.start_date),
    startTime: asTime(row.start_time),
    status: row.status,
    submittedAt: asIso(row.submitted_at),
    supervisorEmail: row.supervisor_email,
    version: row.version,
  };
}

function payloadHash(request: RequestSubmission): string {
  return createHash("sha256")
    .update(JSON.stringify(request), "utf8")
    .digest("hex");
}

async function selectStored(
  sql: PostgresClient | PostgresTransaction,
  source: string,
  externalRequestId: string,
): Promise<StoredRow | undefined> {
  const rows = await sql<StoredRow[]>`
    select id, external_request_id, employee_id, employee_name,
      employee_email, department_code, leave_type_code, leave_category,
      leave_category_code, start_date, end_date, start_time, end_time, reason,
      notes, document_url,
      status, source, payload_hash, submitted_at, created_at, supervisor_email,
      approval_mode, approval_cycle, version, request_kind,
      replacement_availability, replacement_details
    from public.leave_requests
    where source = ${source} and external_request_id = ${externalRequestId}
    limit 1
  `;
  return rows[0];
}

async function resolveRosterEmployee(
  sql: PostgresTransaction,
  input: {
    departmentCode?: string;
    employeeEmail: string;
    employeeName: string;
  },
): Promise<ResolvedEmployee | null> {
  const emailRows = await sql<Array<{ department_code: string; id: string }>>`
    select e.id,
      coalesce(requested_department.code, e.department_code) as department_code
    from public.employees e
    join public.departments primary_department
      on primary_department.code = e.department_code
    left join public.employee_department_memberships requested_membership
      on requested_membership.employee_id = e.id
      and requested_membership.department_code = ${input.departmentCode ?? ""}
    left join public.departments requested_department
      on requested_department.code = requested_membership.department_code
      and requested_department.is_active = true
    where e.is_active = true and primary_department.is_active = true
      and lower(e.email) = lower(${input.employeeEmail})
    limit 2
  `;
  if (emailRows.length === 1) {
    return {
      departmentCode: emailRows[0]!.department_code,
      id: emailRows[0]!.id,
    };
  }

  const normalizedName = normalizeEmployeeAlias(input.employeeName);
  if (normalizedName) {
    const nameRows = await sql<Array<{ department_code: string; id: string }>>`
      select distinct e.id, membership.department_code
      from public.employees e
      join public.employee_department_memberships membership
        on membership.employee_id = e.id
        and membership.department_code = ${input.departmentCode ?? ""}
      join public.departments d on d.code = membership.department_code
      left join public.employee_aliases a on a.employee_id = e.id
      where e.is_active = true and d.is_active = true
        and (
          lower(trim(e.display_name)) = lower(trim(${input.employeeName}))
          or a.normalized_alias = ${normalizedName}
        )
      limit 2
    `;
    if (nameRows.length === 1) {
      return {
        departmentCode: nameRows[0]!.department_code,
        id: nameRows[0]!.id,
      };
    }
    if (nameRows.length > 1) return null;
  }

  if (input.departmentCode !== "doctors") return null;
  const doctorRows = await sql<
    Array<{
      code: string;
      display_name: string;
      employee_id: string;
      aliases: string[] | null;
    }>
  >`
    select d.code, d.display_name, d.employee_id,
      array_remove(array_agg(a.normalized_alias), null) as aliases
    from public.doctors d
    join public.employees e on e.id = d.employee_id
    left join public.doctor_aliases a on a.doctor_code = d.code
    where d.is_active = true and e.is_active = true
    group by d.code, d.display_name, d.employee_id
  `;
  const candidates: DoctorNameCandidate[] = doctorRows.map((doctor) => ({
    aliases: doctor.aliases ?? [],
    code: doctor.code,
    displayName: doctor.display_name,
  }));
  const doctorCode = matchDoctorName(input.employeeName, candidates);
  const doctor = doctorRows.find((candidate) => candidate.code === doctorCode);
  return doctor ? { departmentCode: "doctors", id: doctor.employee_id } : null;
}

export async function storeLeaveRequestPostgres(
  sql: PostgresClient,
  request: RequestSubmission,
): Promise<StoreLeaveRequestResult> {
  return sql.begin((transaction) =>
    storeLeaveRequestInTransaction(transaction, request),
  );
}

/** Share the approval insert transaction with durable intake completion. */
export async function storeLeaveRequestInTransaction(
  sql: PostgresTransaction,
  request: RequestSubmission,
): Promise<StoreLeaveRequestResult> {
  const isExcuse = "requestKind" in request && request.requestKind === "excuse";
  if (!isExcuse) {
    const departmentRows = await sql<Array<{ is_active: boolean }>>`
      select is_active from public.departments
      where code = ${request.departmentCode ?? ""}
      limit 1
    `;
    if (!departmentRows[0]?.is_active) {
      return { kind: "unknown_department" };
    }
  }
  const leaveTypeRows = await sql<ReferenceRow[]>`
    select is_active, timing_mode, duration_minutes
    from public.leave_types
    where code = ${request.leaveType}
    limit 1
  `;
  const leaveType = leaveTypeRows[0];
  if (!leaveType?.is_active) return { kind: "unknown_leave_type" };

  const timingIssues = validateLeaveTiming(request, {
    durationMinutes: leaveType.duration_minutes,
    timingMode: leaveType.timing_mode,
  });
  if (timingIssues.length > 0) {
    return { kind: "timing_invalid", issues: timingIssues };
  }

  const hash = payloadHash(request);
  const transaction = sql;
  const existing = await selectStored(
    transaction,
    request.source,
    request.externalRequestId,
  );
  if (existing) {
    return existing.payload_hash === hash
      ? ({ kind: "replay", request: mapStoredRequest(existing) } as const)
      : ({ kind: "conflict" } as const);
  }

  const rosterEmployee = await resolveRosterEmployee(transaction, {
    ...(request.departmentCode
      ? { departmentCode: request.departmentCode }
      : {}),
    employeeEmail: request.employeeEmail,
    employeeName: request.employeeName,
  });
  // Monthly excuse allowances belong to a durable roster employee, not to a
  // submitted name or department. An explicit department can route a leave
  // request, but it must never create an unaccounted excuse.
  if (isExcuse && !rosterEmployee) {
    return { kind: "unknown_employee" } as const;
  }
  const effectiveDepartmentCode =
    rosterEmployee?.departmentCode ?? request.departmentCode;
  if (!effectiveDepartmentCode) {
    return { kind: "unknown_department" } as const;
  }
  const departmentRows = await transaction<Array<{ is_active: boolean }>>`
      select is_active from public.departments
      where code = ${effectiveDepartmentCode}
      limit 1
    `;
  if (!departmentRows[0]?.is_active) {
    return { kind: "unknown_department" } as const;
  }

  const requestedCategory = request.leaveCategory?.trim() ?? "";
  const categoryRows = await transaction<Array<{ code: string }>>`
      select code from public.leave_categories
      where is_active = true and (
          lower(code) = lower(${requestedCategory.replace(/\s+/gu, "_")})
          or lower(name) = lower(${requestedCategory})
        )
      limit 1
    `;
  const category = categoryRows[0];
  if (!category) {
    return { kind: "unknown_leave_category" } as const;
  }
  const leaveCategoryCode = category.code;
  const isAnnualLeave = !isExcuse && leaveCategoryCode === "annual_leave";
  if (isAnnualLeave && !rosterEmployee) {
    return { kind: "unknown_employee" } as const;
  }
  if (isAnnualLeave && request.leaveType !== "full_day") {
    return { kind: "annual_leave_requires_full_day" } as const;
  }
  const annualSnapshot = isAnnualLeave
    ? await calculateAnnualLeaveSnapshotPostgres(transaction, {
        departmentCode: effectiveDepartmentCode,
        employeeId: rosterEmployee!.id,
        endDate: request.endDate,
        startDate: request.startDate,
      })
    : null;
  if (annualSnapshot?.kind === "annual_schedule_required") {
    return { kind: "annual_schedule_required" } as const;
  }
  if (annualSnapshot?.kind === "annual_no_chargeable_days") {
    return { kind: "annual_no_chargeable_days" } as const;
  }

  const workflowRows = await transaction<
    Array<{
      approval_mode: "manager_one_step" | "supervisor_then_director";
    }>
  >`
      select approval_mode from public.workflow_preferences
      where id = 1
      for share
    `;
  const workflow = workflowRows[0];
  if (!workflow) throw new Error("Workflow preferences are not configured");

  let managerRows = request.supervisorEmail
    ? await transaction<Array<{ id: string }>>`
          select id from public.users
          where email = ${request.supervisorEmail}
            and role = 'manager' and is_active = true
          limit 1
        `
    : [];
  if (managerRows.length === 0) {
    managerRows = await transaction<Array<{ id: string }>>`
        select manager.id
        from public.department_manager_assignments assignment
        join public.users manager on manager.id = assignment.manager_user_id
        where assignment.department_code = ${effectiveDepartmentCode}
          and manager.role = 'manager'
          and manager.is_active = true
        limit 1
      `;
  }
  const requestId = randomUUID();
  const inserted = await transaction<Array<{ id: string }>>`
      insert into public.leave_requests (
        id, external_request_id, employee_id, employee_name, employee_email,
        department_code, leave_type_code, leave_category, leave_category_code,
        start_date, end_date, start_time, end_time, reason, notes, document_url,
        status, source,
        payload_hash, submitted_at, supervisor_email, approval_mode,
        approval_cycle, version, assigned_manager_user_id, request_kind,
        replacement_availability, replacement_details
      ) values (
        ${requestId}, ${request.externalRequestId},
        ${rosterEmployee?.id ?? null}, ${request.employeeName},
        ${request.employeeEmail},
        ${effectiveDepartmentCode},
        ${request.leaveType}, ${request.leaveCategory ?? null},
        ${leaveCategoryCode},
        ${request.startDate}::date, ${request.endDate}::date,
        ${request.startTime}::time, ${request.endTime}::time,
        ${request.reason}, ${request.notes},
        ${"documentUrl" in request ? (request.documentUrl ?? null) : null},
        'pending', ${request.source}, ${hash},
        ${request.submittedAt}::timestamptz, ${request.supervisorEmail ?? null},
        ${workflow.approval_mode}, 1, 1, ${managerRows[0]?.id ?? null},
        ${"requestKind" in request ? request.requestKind : "leave"},
        ${
          "replacementAvailability" in request
            ? request.replacementAvailability
            : null
        },
        ${
          "replacementDetails" in request
            ? (request.replacementDetails ?? null)
            : null
        }
      )
      on conflict (source, external_request_id) do nothing
      returning id
    `;
  const stored = await selectStored(
    transaction,
    request.source,
    request.externalRequestId,
  );
  if (!stored) throw new Error("Inserted leave request could not be read back");
  if (inserted.length === 0) {
    return stored.payload_hash === hash
      ? ({ kind: "replay", request: mapStoredRequest(stored) } as const)
      : ({ kind: "conflict" } as const);
  }
  if (annualSnapshot?.kind === "ok") {
    await insertAnnualLeaveSnapshotPostgres(transaction, {
      approvalCycle: 1,
      dates: annualSnapshot.dates,
      employeeId: rosterEmployee!.id,
      requestId,
    });
  }
  if (isExcuse) {
    if (leaveType.duration_minutes === null) {
      throw new Error("Excuse leave type is missing its fixed duration");
    }
    await insertExcuseRequestSnapshotPostgres(transaction, {
      approvalCycle: 1,
      employeeId: rosterEmployee!.id,
      minutes: leaveType.duration_minutes,
      month: request.startDate.slice(0, 7),
      requestId,
    });
  }
  return { kind: "created", request: mapStoredRequest(stored) } as const;
}
