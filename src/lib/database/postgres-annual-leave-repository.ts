import { randomUUID } from "node:crypto";
import {
  creditServiceRequest,
  lockServiceEmployee,
  serviceProfile,
  serviceRequestImpacts,
  validateServiceRequest,
} from "@/lib/database/service-leave-repository";

import type {
  PostgresClient,
  PostgresTransaction,
} from "@/lib/database/postgres";
import {
  type AnnualLeaveBalanceImpact,
  type AnnualLeaveDebitResult,
  type AnnualLeaveSnapshotDate,
  type AnnualLeaveSnapshotResult,
} from "@/lib/database/annual-leave-repository";
import {
  ANNUAL_LEAVE_ENTITLEMENT_DAYS,
  calculateAnnualLeaveChargeDates,
  type AnnualLeaveAdjustmentInput,
  type AnnualLeaveBalanceSummary,
  type AnnualLeaveEmployeeDetail,
  type AnnualLeaveImpact,
  type AnnualLeaveLedgerEntry,
} from "@/lib/domain/annual-leave";

interface DoctorRow {
  alternating_week_anchor: Date | string | null;
  code: string;
  display_name: string;
  source_note: string;
  specialty: string;
}

interface DoctorScheduleRow {
  clinics: string;
  recurrence: "alternating" | "weekly";
  time_label: string | null;
  weekday: number;
}

interface AnnualRequestDateRow {
  leave_date: Date | string;
  leave_year: number;
}

interface AnnualAccountRow {
  entitlement_days: number;
  leave_year: number;
}

interface AnnualDebitRow {
  days_delta: number;
  employee_id: string;
  id: string;
  leave_year: number;
}

interface BalanceRow {
  department_code: string;
  department_name: string;
  employee_email: string | null;
  employee_id: string;
  employee_name: string;
  entitlement_days: number;
  is_active: boolean;
  ledger_delta: number | string;
  manual_delta: number | string;
  pending_days: number | string;
  request_delta: number | string;
  version: number;
}

interface LedgerRow {
  actor_email: string | null;
  actor_name: string | null;
  actor_user_id: string | null;
  approval_cycle: number | null;
  created_at: Date | string;
  days_delta: number;
  employee_id: string;
  entry_type: "manual_adjustment" | "request_credit" | "request_debit";
  id: string;
  leave_request_id: string | null;
  leave_year: number;
  note: string | null;
  reversal_of_entry_id: string | null;
}

export type AnnualLeaveAdjustmentResult =
  | { detail: AnnualLeaveEmployeeDetail; kind: "ok" }
  | { kind: "not_found" }
  | { kind: "conflict" }
  | { availableDays: number; kind: "insufficient_balance" };

function asDate(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString().slice(0, 10)
    : value.slice(0, 10);
}

function asIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

export async function calculateAnnualLeaveSnapshotPostgres(
  sql: PostgresTransaction,
  input: {
    departmentCode: string;
    employeeId: string;
    endDate: string;
    startDate: string;
  },
): Promise<AnnualLeaveSnapshotResult> {
  if (input.departmentCode !== "doctors") {
    const calculation = calculateAnnualLeaveChargeDates(input);
    if (calculation.kind !== "ok") {
      return { kind: "annual_schedule_required" };
    }
    return calculation.chargeDates.length > 0
      ? { kind: "ok", dates: calculation.chargeDates }
      : { kind: "annual_no_chargeable_days" };
  }

  const doctors = await sql<DoctorRow[]>`
    select code, display_name, specialty, alternating_week_anchor, source_note
    from public.doctors
    where employee_id = ${input.employeeId} and is_active = true
    limit 1
  `;
  const doctor = doctors[0];
  if (!doctor) return { kind: "annual_schedule_required" };

  const entries = await sql<DoctorScheduleRow[]>`
    select weekday, clinics, time_label, recurrence
    from public.doctor_schedule_entries
    where doctor_code = ${doctor.code}
    order by weekday
  `;
  const alternatingWeekAnchor = doctor.alternating_week_anchor
    ? asDate(doctor.alternating_week_anchor)
    : null;
  if (
    entries.length === 0 ||
    (alternatingWeekAnchor === null &&
      entries.some((entry) => entry.recurrence === "alternating"))
  ) {
    return { kind: "annual_schedule_required" };
  }

  const calculation = calculateAnnualLeaveChargeDates({
    departmentCode: input.departmentCode,
    doctorSchedule: {
      alternatingWeekAnchor,
      code: doctor.code,
      displayName: doctor.display_name,
      entries: entries.map((entry) => ({
        clinics: entry.clinics,
        recurrence: entry.recurrence,
        timeLabel: entry.time_label,
        weekday: entry.weekday,
      })),
      sourceNote: doctor.source_note,
      specialty: doctor.specialty,
    },
    endDate: input.endDate,
    startDate: input.startDate,
  });
  if (calculation.kind !== "ok") {
    return { kind: "annual_schedule_required" };
  }
  return calculation.chargeDates.length > 0
    ? { kind: "ok", dates: calculation.chargeDates }
    : { kind: "annual_no_chargeable_days" };
}

export async function insertAnnualLeaveSnapshotPostgres(
  sql: PostgresTransaction,
  input: {
    approvalCycle: number;
    dates: readonly AnnualLeaveSnapshotDate[];
    employeeId: string;
    requestId: string;
  },
): Promise<void> {
  for (const date of input.dates) {
    await sql`
      insert into public.annual_leave_request_dates (
        leave_request_id, approval_cycle, leave_date, leave_year, employee_id,
        counting_method
      ) values (
        ${input.requestId}, ${input.approvalCycle}, ${date.date}::date,
        ${date.year}, ${input.employeeId}, ${date.countingMethod}
      )
    `;
  }
}

export async function copyAnnualLeaveSnapshotCyclePostgres(
  sql: PostgresTransaction,
  input: {
    fromCycle: number;
    requestId: string;
    toCycle: number;
  },
): Promise<void> {
  await sql`
    insert into public.annual_leave_request_dates (
      leave_request_id, approval_cycle, leave_date, leave_year, employee_id,
      counting_method
    )
    select leave_request_id, ${input.toCycle}, leave_date, leave_year,
      employee_id, counting_method
    from public.annual_leave_request_dates
    where leave_request_id = ${input.requestId}
      and approval_cycle = ${input.fromCycle}
  `;
}

function groupRequestedDays(
  dates: readonly AnnualRequestDateRow[],
): Map<number, number> {
  const grouped = new Map<number, number>();
  for (const date of dates) {
    grouped.set(date.leave_year, (grouped.get(date.leave_year) ?? 0) + 1);
  }
  return grouped;
}

async function lockAnnualAccount(
  sql: PostgresTransaction,
  employeeId: string,
  year: number,
  create = false,
): Promise<AnnualAccountRow> {
  await sql`
    select pg_advisory_xact_lock(
      hashtextextended(${`${employeeId}:${year}`}, 0)
    )
  `;
  if (create) await ensureAnnualAccountRow(sql, employeeId, year);
  const rows = await sql<AnnualAccountRow[]>`
    select leave_year, entitlement_days
    from public.annual_leave_accounts
    where employee_id = ${employeeId} and leave_year = ${year}
    for update
  `;
  return (
    rows[0] ?? {
      entitlement_days: ANNUAL_LEAVE_ENTITLEMENT_DAYS,
      leave_year: year,
    }
  );
}

/**
 * Locks all affected employee/year balances in a stable order. A date
 * correction can move an approved request across calendar years, so locking
 * the union before crediting the old cycle avoids cross-request deadlocks.
 */
export async function lockAnnualLeaveAccountYearsPostgres(
  sql: PostgresTransaction,
  employeeId: string,
  years: readonly number[],
): Promise<void> {
  await lockServiceEmployee(sql, employeeId);
  for (const year of [...new Set(years)].sort((left, right) => left - right)) {
    await lockAnnualAccount(sql, employeeId, year);
  }
}

async function ensureAnnualAccountRow(
  sql: PostgresTransaction,
  employeeId: string,
  year: number,
): Promise<void> {
  await sql`
    insert into public.annual_leave_accounts (
      employee_id, leave_year, entitlement_days
    ) values (
      ${employeeId}, ${year}, ${ANNUAL_LEAVE_ENTITLEMENT_DAYS}
    )
    on conflict (employee_id, leave_year) do nothing
  `;
}

async function availableAnnualDays(
  sql: PostgresTransaction,
  employeeId: string,
  year: number,
  entitlementDays: number,
): Promise<number> {
  const rows = await sql<Array<{ balance_delta: number | string }>>`
    select coalesce(sum(days_delta), 0) as balance_delta
    from public.annual_leave_ledger
    where employee_id = ${employeeId} and leave_year = ${year}
  `;
  return entitlementDays + Number(rows[0]?.balance_delta ?? 0);
}

async function overlappingAnnualDates(
  sql: PostgresTransaction,
  input: {
    approvalCycle: number;
    employeeId: string;
    requestId: string;
  },
): Promise<string[]> {
  const rows = await sql<Array<{ leave_date: Date | string }>>`
    select distinct current_dates.leave_date
    from public.annual_leave_request_dates current_dates
    join public.annual_leave_request_dates existing_dates
      on existing_dates.employee_id = current_dates.employee_id
      and existing_dates.leave_date = current_dates.leave_date
      and existing_dates.leave_request_id <> current_dates.leave_request_id
    join public.leave_requests existing_request
      on existing_request.id = existing_dates.leave_request_id
      and existing_request.approval_cycle = existing_dates.approval_cycle
    where current_dates.leave_request_id = ${input.requestId}
      and current_dates.approval_cycle = ${input.approvalCycle}
      and current_dates.employee_id = ${input.employeeId}
      and existing_request.status = 'approved'
      and existing_request.leave_category_code = 'annual_leave'
    order by current_dates.leave_date
  `;
  return rows.map((row) => asDate(row.leave_date));
}

/** Caller must keep this in the same transaction as final request approval. */
export async function debitAnnualLeaveRequestPostgres(
  sql: PostgresTransaction,
  input: {
    actorUserId: string;
    approvalCycle: number;
    employeeId: string;
    note: string | null;
    requestId: string;
  },
): Promise<AnnualLeaveDebitResult> {
  const serviceResult = await validateServiceRequest(sql, input, input);
  if (serviceResult) return serviceResult;
  const validation = await validateAnnualLeaveRequestDebitPostgres(sql, input);
  if (validation.kind !== "ok") return validation;

  for (const balance of validation.balances) {
    await ensureAnnualAccountRow(sql, input.employeeId, balance.year);
    await sql`
      insert into public.annual_leave_ledger (
        id, employee_id, leave_year, entry_type, days_delta,
        leave_request_id, approval_cycle, actor_user_id, note
      ) values (
        ${randomUUID()}, ${input.employeeId}, ${balance.year},
        'request_debit', ${-balance.requestedDays}, ${input.requestId},
        ${input.approvalCycle}, ${input.actorUserId}, ${input.note}
      )
    `;
    await sql`
      update public.annual_leave_accounts
      set version = version + 1
      where employee_id = ${input.employeeId}
        and leave_year = ${balance.year}
    `;
  }
  return validation;
}

/** Validates a snapshotted annual request without writing ledger entries. */
export async function validateAnnualLeaveRequestDebitPostgres(
  sql: PostgresTransaction,
  input: {
    approvalCycle: number;
    employeeId: string;
    requestId: string;
  },
): Promise<AnnualLeaveDebitResult> {
  const serviceResult = await validateServiceRequest(sql, input);
  if (serviceResult) return serviceResult;
  const dateRows = await sql<AnnualRequestDateRow[]>`
    select leave_date, leave_year
    from public.annual_leave_request_dates
    where leave_request_id = ${input.requestId}
      and approval_cycle = ${input.approvalCycle}
    order by leave_date
  `;
  if (dateRows.length === 0) return { kind: "annual_no_chargeable_days" };

  const requestedByYear = groupRequestedDays(dateRows);
  const balances: AnnualLeaveBalanceImpact[] = [];
  for (const [year, requestedDays] of [...requestedByYear.entries()].sort(
    ([left], [right]) => left - right,
  )) {
    const account = await lockAnnualAccount(sql, input.employeeId, year);
    balances.push({
      availableDays: await availableAnnualDays(
        sql,
        input.employeeId,
        year,
        account.entitlement_days,
      ),
      requestedDays,
      year,
    });
  }

  const overlaps = await overlappingAnnualDates(sql, input);
  if (overlaps.length > 0) {
    return { kind: "annual_leave_overlap", dates: overlaps };
  }
  if (
    balances.some((balance) => balance.availableDays < balance.requestedDays)
  ) {
    return { kind: "insufficient_annual_leave", balances };
  }
  return { kind: "ok", balances };
}

/** Caller must keep this in the same transaction as approved cancellation. */
export async function creditAnnualLeaveRequestPostgres(
  sql: PostgresTransaction,
  input: {
    actorUserId: string;
    approvalCycle: number;
    note: string;
    requestId: string;
  },
): Promise<void> {
  if (await creditServiceRequest(sql, input)) return;
  const debits = await sql<AnnualDebitRow[]>`
    select id, employee_id, leave_year, days_delta
    from public.annual_leave_ledger
    where leave_request_id = ${input.requestId}
      and approval_cycle = ${input.approvalCycle}
      and entry_type = 'request_debit'
    order by leave_year
  `;
  if (debits.length === 0) {
    // Legacy approved rows may predate roster links and accounting snapshots.
    return;
  }

  // Account rows are locked in ascending year order, matching debit approval,
  // to avoid deadlocks with a simultaneous cross-year request.
  for (const debit of debits) {
    await lockAnnualAccount(sql, debit.employee_id, debit.leave_year, true);
  }
  for (const debit of debits) {
    await sql`
      insert into public.annual_leave_ledger (
        id, employee_id, leave_year, entry_type, days_delta,
        leave_request_id, approval_cycle, reversal_of_entry_id,
        actor_user_id, note
      ) values (
        ${randomUUID()}, ${debit.employee_id}, ${debit.leave_year},
        'request_credit', ${-Number(debit.days_delta)}, ${input.requestId},
        ${input.approvalCycle}, ${debit.id}, ${input.actorUserId}, ${input.note}
      )
    `;
    await sql`
      update public.annual_leave_accounts
      set version = version + 1
      where employee_id = ${debit.employee_id}
        and leave_year = ${debit.leave_year}
    `;
  }
}

function mapBalance(row: BalanceRow, year: number): AnnualLeaveBalanceSummary {
  const entitlementDays = Number(row.entitlement_days);
  const adjustmentDays = Number(row.manual_delta);
  const usedDays = -Number(row.request_delta);
  return {
    adjustmentDays,
    availableDays: entitlementDays + Number(row.ledger_delta),
    departmentCode: row.department_code,
    departmentName: row.department_name,
    employeeEmail: row.employee_email,
    employeeId: row.employee_id,
    employeeName: row.employee_name,
    entitlementDays,
    isActive: row.is_active,
    pendingDays: Number(row.pending_days),
    usedDays,
    version: Number(row.version),
    year,
  };
}

async function selectBalanceRows(
  sql: PostgresClient | PostgresTransaction,
  year: number,
  employeeId: string | null = null,
): Promise<BalanceRow[]> {
  return sql<BalanceRow[]>`
    select
      employee.id as employee_id,
      employee.display_name as employee_name,
      employee.email as employee_email,
      employee.department_code,
      department.name as department_name,
      employee.is_active,
      coalesce(account.entitlement_days, ${ANNUAL_LEAVE_ENTITLEMENT_DAYS})
        as entitlement_days,
      coalesce(account.version, 1) as version,
      coalesce((
        select sum(ledger.days_delta)
        from public.annual_leave_ledger ledger
        where ledger.employee_id = employee.id
          and ledger.leave_year = ${year}
      ), 0) as ledger_delta,
      coalesce((
        select sum(ledger.days_delta)
        from public.annual_leave_ledger ledger
        where ledger.employee_id = employee.id
          and ledger.leave_year = ${year}
          and ledger.entry_type = 'manual_adjustment'
      ), 0) as manual_delta,
      coalesce((
        select sum(ledger.days_delta)
        from public.annual_leave_ledger ledger
        where ledger.employee_id = employee.id
          and ledger.leave_year = ${year}
          and ledger.entry_type in ('request_debit', 'request_credit')
      ), 0) as request_delta,
      coalesce((
        select count(*)
        from public.annual_leave_request_dates request_date
        join public.leave_requests request
          on request.id = request_date.leave_request_id
          and request.approval_cycle = request_date.approval_cycle
        where request_date.employee_id = employee.id
          and request_date.leave_year = ${year}
          and request.status = 'pending'
          and request.leave_category_code = 'annual_leave'
      ), 0) as pending_days
    from public.employees employee
    join public.departments department
      on department.code = employee.department_code
    left join public.annual_leave_accounts account
      on account.employee_id = employee.id and account.leave_year = ${year}
    where (${employeeId}::text is null or employee.id = ${employeeId})
    order by department.name, employee.display_name, employee.id
  `;
}

export async function listAnnualLeaveBalancesPostgres(
  sql: PostgresClient,
  query: { year: number },
): Promise<AnnualLeaveBalanceSummary[]> {
  const rows = await selectBalanceRows(sql, query.year);
  return rows.map((row) => mapBalance(row, query.year));
}

function mapLedger(row: LedgerRow): AnnualLeaveLedgerEntry {
  return {
    actorEmail: row.actor_email,
    actorName: row.actor_name,
    actorUserId: row.actor_user_id,
    approvalCycle: row.approval_cycle,
    createdAt: asIso(row.created_at),
    daysDelta: Number(row.days_delta),
    employeeId: row.employee_id,
    entryType: row.entry_type,
    id: row.id,
    leaveRequestId: row.leave_request_id,
    note: row.note,
    reversalOfEntryId: row.reversal_of_entry_id,
    year: row.leave_year,
  };
}

async function selectEmployeeDetail(
  sql: PostgresClient | PostgresTransaction,
  employeeId: string,
  year: number,
): Promise<AnnualLeaveEmployeeDetail | null> {
  const balanceRow = (await selectBalanceRows(sql, year, employeeId))[0];
  if (!balanceRow) return null;
  const ledger = await sql<LedgerRow[]>`
    select ledger.id, ledger.employee_id, ledger.leave_year,
      ledger.entry_type, ledger.days_delta, ledger.leave_request_id,
      ledger.approval_cycle, ledger.reversal_of_entry_id,
      ledger.actor_user_id, ledger.note, ledger.created_at,
      actor.display_name as actor_name, actor.email as actor_email
    from public.annual_leave_ledger ledger
    left join public.users actor on actor.id = ledger.actor_user_id
    where ledger.employee_id = ${employeeId}
      and ledger.leave_year = ${year}
    order by ledger.created_at desc, ledger.id desc
  `;
  return {
    balance: mapBalance(balanceRow, year),
    ledger: ledger.map(mapLedger),
  };
}

export async function getAnnualLeaveEmployeeDetailPostgres(
  sql: PostgresClient,
  employeeId: string,
  year: number,
): Promise<AnnualLeaveEmployeeDetail | null> {
  return selectEmployeeDetail(sql, employeeId, year);
}

export async function adjustAnnualLeaveBalancePostgres(
  sql: PostgresClient,
  actorUserId: string,
  employeeId: string,
  input: AnnualLeaveAdjustmentInput,
): Promise<AnnualLeaveAdjustmentResult> {
  return sql.begin(async (transaction) => {
    await lockServiceEmployee(transaction, employeeId);
    if (await serviceProfile(transaction, employeeId))
      return { kind: "conflict" } as const;
    const employees = await transaction<Array<{ id: string }>>`
      select id from public.employees where id = ${employeeId} limit 1
    `;
    if (!employees[0]) return { kind: "not_found" } as const;

    const account = await lockAnnualAccount(
      transaction,
      employeeId,
      input.year,
    );
    const accountRows = await transaction<Array<{ version: number }>>`
      select version from public.annual_leave_accounts
      where employee_id = ${employeeId} and leave_year = ${input.year}
      for update
    `;
    const version = Number(accountRows[0]?.version ?? 1);
    if (version !== input.version) return { kind: "conflict" } as const;

    const availableDays = await availableAnnualDays(
      transaction,
      employeeId,
      input.year,
      account.entitlement_days,
    );
    if (availableDays + input.daysDelta < 0) {
      return {
        availableDays,
        kind: "insufficient_balance",
      } as const;
    }

    await ensureAnnualAccountRow(transaction, employeeId, input.year);

    await transaction`
      insert into public.annual_leave_ledger (
        id, employee_id, leave_year, entry_type, days_delta,
        actor_user_id, note
      ) values (
        ${randomUUID()}, ${employeeId}, ${input.year}, 'manual_adjustment',
        ${input.daysDelta}, ${actorUserId}, ${input.note}
      )
    `;
    const updated = await transaction<Array<{ version: number }>>`
      update public.annual_leave_accounts
      set version = version + 1
      where employee_id = ${employeeId} and leave_year = ${input.year}
        and version = ${input.version}
      returning version
    `;
    if (updated.length !== 1) {
      // The account row is transaction-locked and its version was checked
      // before the ledger insert. Returning here would commit that ledger row;
      // throwing guarantees the whole mutation is rolled back instead.
      throw new Error("Annual leave account changed after it was locked");
    }

    const detail = await selectEmployeeDetail(
      transaction,
      employeeId,
      input.year,
    );
    if (!detail) throw new Error("Adjusted annual leave account disappeared");
    return { detail, kind: "ok" } as const;
  });
}

export async function getAnnualLeaveRequestImpactsPostgres(
  sql: PostgresClient | PostgresTransaction,
  input: {
    approvalCycle: number;
    employeeId: string;
    requestId: string;
    status: "approved" | "cancelled" | "pending" | "rejected";
  },
): Promise<AnnualLeaveImpact[]> {
  const serviceImpacts = await serviceRequestImpacts(sql, input);
  if (serviceImpacts) return serviceImpacts;
  const charges = await sql<
    Array<{ charge_days: number | string; leave_year: number }>
  >`
    select leave_year, count(*) as charge_days
    from public.annual_leave_request_dates
    where leave_request_id = ${input.requestId}
      and approval_cycle = ${input.approvalCycle}
    group by leave_year
    order by leave_year
  `;
  const impacts: AnnualLeaveImpact[] = [];
  for (const charge of charges) {
    const balanceRows = await selectBalanceRows(
      sql,
      Number(charge.leave_year),
      input.employeeId,
    );
    const balanceRow = balanceRows[0];
    if (!balanceRow) continue;
    const balance = mapBalance(balanceRow, Number(charge.leave_year));
    const chargeDays = Number(charge.charge_days);
    const availableAfterApproval =
      input.status === "pending"
        ? balance.availableDays - chargeDays
        : balance.availableDays;
    impacts.push({
      adjustmentDays: balance.adjustmentDays,
      availableAfterApproval,
      availableDays: balance.availableDays,
      chargeDays,
      entitlementDays: balance.entitlementDays,
      insufficient: input.status === "pending" && availableAfterApproval < 0,
      pendingDays: balance.pendingDays,
      usedDays: balance.usedDays,
      year: balance.year,
    });
  }
  return impacts;
}
