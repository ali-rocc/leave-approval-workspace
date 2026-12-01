import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { PostgresClient } from "@/lib/database/postgres";
import {
  adjustAnnualLeaveBalancePostgres,
  getAnnualLeaveEmployeeDetailPostgres,
  getAnnualLeaveRequestImpactsPostgres,
  listAnnualLeaveBalancesPostgres,
  type AnnualLeaveAdjustmentResult as PostgresAnnualLeaveAdjustmentResult,
} from "@/lib/database/postgres-annual-leave-repository";
import { isPostgresDatabase } from "@/lib/database/runtime-database";
import {
  ANNUAL_LEAVE_ENTITLEMENT_DAYS,
  calculateAnnualLeaveChargeDates,
  type AnnualLeaveAdjustmentInput,
  type AnnualLeaveBalanceSummary,
  type AnnualLeaveChargeDate,
  type AnnualLeaveEmployeeDetail,
  type AnnualLeaveImpact,
  type AnnualLeaveLedgerEntry,
} from "@/lib/domain/annual-leave";

export type AnnualLeaveSnapshotDate = AnnualLeaveChargeDate;

export type AnnualLeaveSnapshotResult =
  | { kind: "ok"; dates: AnnualLeaveSnapshotDate[] }
  | { kind: "annual_schedule_required" }
  | { kind: "annual_no_chargeable_days" };

export interface AnnualLeaveBalanceImpact {
  availableDays: number;
  requestedDays: number;
  year: number;
}

export type AnnualLeaveDebitResult =
  | { kind: "ok"; balances: AnnualLeaveBalanceImpact[] }
  | {
      kind: "insufficient_annual_leave";
      balances: AnnualLeaveBalanceImpact[];
      message?: string;
    }
  | { kind: "annual_leave_overlap"; dates: string[] }
  | { kind: "annual_no_chargeable_days" };

interface DoctorRow {
  alternating_week_anchor: string | null;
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
  leave_date: string;
  leave_year: number;
}

interface AnnualAccountRow {
  entitlement_days: number;
  leave_year: number;
}

interface AnnualDebitRow {
  days_delta: number;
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
  is_active: number;
  ledger_delta: number;
  manual_delta: number;
  pending_days: number;
  request_delta: number;
  version: number;
}

interface LedgerRow {
  actor_email: string | null;
  actor_name: string | null;
  actor_user_id: string | null;
  approval_cycle: number | null;
  created_at: string;
  days_delta: number;
  employee_id: string;
  entry_type: "manual_adjustment" | "request_credit" | "request_debit";
  id: string;
  leave_request_id: string | null;
  leave_year: number;
  note: string | null;
  reversal_of_entry_id: string | null;
}

export type AnnualLeaveAdjustmentResult = PostgresAnnualLeaveAdjustmentResult;

/**
 * Calculates the immutable annual-leave date snapshot from the employee's
 * durable roster link. Non-doctors use the Saturday-through-Thursday clinic
 * workweek. Doctors are charged only for their configured weekly or
 * alternating attendance dates.
 */
export function calculateAnnualLeaveSnapshot(
  database: DatabaseSync,
  input: {
    departmentCode: string;
    employeeId: string;
    endDate: string;
    startDate: string;
  },
): AnnualLeaveSnapshotResult {
  if (input.departmentCode !== "doctors") {
    const calculation = calculateAnnualLeaveChargeDates(input);
    if (calculation.kind !== "ok") {
      return { kind: "annual_schedule_required" };
    }
    return calculation.chargeDates.length > 0
      ? { kind: "ok", dates: calculation.chargeDates }
      : { kind: "annual_no_chargeable_days" };
  }

  const doctor = database
    .prepare(
      `
        select code, display_name, specialty, alternating_week_anchor,
          source_note
        from doctors
        where employee_id = ? and is_active = 1
      `,
    )
    .get(input.employeeId) as DoctorRow | undefined;
  if (!doctor) return { kind: "annual_schedule_required" };

  const entries = database
    .prepare(
      `
        select weekday, clinics, time_label, recurrence
        from doctor_schedule_entries
        where doctor_code = ?
        order by weekday
      `,
    )
    .all(doctor.code) as unknown as DoctorScheduleRow[];
  if (
    entries.length === 0 ||
    (doctor.alternating_week_anchor === null &&
      entries.some((entry) => entry.recurrence === "alternating"))
  ) {
    return { kind: "annual_schedule_required" };
  }

  const calculation = calculateAnnualLeaveChargeDates({
    departmentCode: input.departmentCode,
    doctorSchedule: {
      alternatingWeekAnchor: doctor.alternating_week_anchor,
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

export function insertAnnualLeaveSnapshot(
  database: DatabaseSync,
  input: {
    approvalCycle: number;
    dates: readonly AnnualLeaveSnapshotDate[];
    employeeId: string;
    requestId: string;
  },
): void {
  const insert = database.prepare(`
    insert into annual_leave_request_dates (
      leave_request_id, approval_cycle, leave_date, leave_year, employee_id,
      counting_method
    ) values (?, ?, ?, ?, ?, ?)
  `);
  for (const date of input.dates) {
    insert.run(
      input.requestId,
      input.approvalCycle,
      date.date,
      date.year,
      input.employeeId,
      date.countingMethod,
    );
  }
}

export function copyAnnualLeaveSnapshotCycle(
  database: DatabaseSync,
  input: {
    fromCycle: number;
    requestId: string;
    toCycle: number;
  },
): void {
  database
    .prepare(
      `
        insert into annual_leave_request_dates (
          leave_request_id, approval_cycle, leave_date, leave_year, employee_id,
          counting_method
        )
        select leave_request_id, ?, leave_date, leave_year, employee_id,
          counting_method
        from annual_leave_request_dates
        where leave_request_id = ? and approval_cycle = ?
      `,
    )
    .run(input.toCycle, input.requestId, input.fromCycle);
}

function requestDates(
  database: DatabaseSync,
  requestId: string,
  approvalCycle: number,
): AnnualRequestDateRow[] {
  return database
    .prepare(
      `
        select leave_date, leave_year
        from annual_leave_request_dates
        where leave_request_id = ? and approval_cycle = ?
        order by leave_date
      `,
    )
    .all(requestId, approvalCycle) as unknown as AnnualRequestDateRow[];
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

function ensureAnnualAccount(
  database: DatabaseSync,
  employeeId: string,
  year: number,
): AnnualAccountRow {
  database
    .prepare(
      `
        insert or ignore into annual_leave_accounts (
          employee_id, leave_year, entitlement_days
        ) values (?, ?, ?)
      `,
    )
    .run(employeeId, year, ANNUAL_LEAVE_ENTITLEMENT_DAYS);
  const account = database
    .prepare(
      `
        select leave_year, entitlement_days
        from annual_leave_accounts
        where employee_id = ? and leave_year = ?
      `,
    )
    .get(employeeId, year) as AnnualAccountRow | undefined;
  if (!account) throw new Error("Annual leave account could not be created");
  return account;
}

function availableAnnualDays(
  database: DatabaseSync,
  employeeId: string,
  year: number,
  entitlementDays: number,
): number {
  const ledger = database
    .prepare(
      `
        select coalesce(sum(days_delta), 0) as balance_delta
        from annual_leave_ledger
        where employee_id = ? and leave_year = ?
      `,
    )
    .get(employeeId, year) as { balance_delta: number };
  return entitlementDays + ledger.balance_delta;
}

function overlappingAnnualDates(
  database: DatabaseSync,
  input: {
    approvalCycle: number;
    employeeId: string;
    requestId: string;
  },
): string[] {
  const rows = database
    .prepare(
      `
        select distinct current_dates.leave_date
        from annual_leave_request_dates current_dates
        join annual_leave_request_dates existing_dates
          on existing_dates.employee_id = current_dates.employee_id
          and existing_dates.leave_date = current_dates.leave_date
          and existing_dates.leave_request_id <> current_dates.leave_request_id
        join leave_requests existing_request
          on existing_request.id = existing_dates.leave_request_id
          and existing_request.approval_cycle = existing_dates.approval_cycle
        where current_dates.leave_request_id = ?
          and current_dates.approval_cycle = ?
          and current_dates.employee_id = ?
          and existing_request.status = 'approved'
          and existing_request.leave_category_code = 'annual_leave'
        order by current_dates.leave_date
      `,
    )
    .all(
      input.requestId,
      input.approvalCycle,
      input.employeeId,
    ) as unknown as Array<{
    leave_date: string;
  }>;
  return rows.map((row) => row.leave_date);
}

/**
 * Debits a final annual-leave approval. The caller must already own the write
 * transaction (`begin immediate`) and must keep it open through the request
 * status and audit writes.
 */
export function debitAnnualLeaveRequest(
  database: DatabaseSync,
  input: {
    actorUserId: string;
    approvalCycle: number;
    employeeId: string;
    note: string | null;
    requestId: string;
  },
): AnnualLeaveDebitResult {
  const validation = validateAnnualLeaveRequestDebit(database, input);
  if (validation.kind !== "ok") return validation;

  const insertLedger = database.prepare(`
    insert into annual_leave_ledger (
      id, employee_id, leave_year, entry_type, days_delta, leave_request_id,
      approval_cycle, actor_user_id, note
    ) values (?, ?, ?, 'request_debit', ?, ?, ?, ?, ?)
  `);
  const incrementAccount = database.prepare(`
    update annual_leave_accounts
    set version = version + 1
    where employee_id = ? and leave_year = ?
  `);
  for (const balance of validation.balances) {
    insertLedger.run(
      randomUUID(),
      input.employeeId,
      balance.year,
      -balance.requestedDays,
      input.requestId,
      input.approvalCycle,
      input.actorUserId,
      input.note,
    );
    incrementAccount.run(input.employeeId, balance.year);
  }
  return validation;
}

/**
 * Validates a snapshotted annual request without changing its ledger. Date
 * corrections use this for pending and terminal requests so invalid revised
 * ranges cannot be saved merely because they are not currently approved.
 */
export function validateAnnualLeaveRequestDebit(
  database: DatabaseSync,
  input: {
    approvalCycle: number;
    employeeId: string;
    requestId: string;
  },
): AnnualLeaveDebitResult {
  const dates = requestDates(database, input.requestId, input.approvalCycle);
  if (dates.length === 0) return { kind: "annual_no_chargeable_days" };

  const overlaps = overlappingAnnualDates(database, input);
  if (overlaps.length > 0) {
    return { kind: "annual_leave_overlap", dates: overlaps };
  }

  const requestedByYear = groupRequestedDays(dates);
  const balances = [...requestedByYear.entries()]
    .sort(([left], [right]) => left - right)
    .map(([year, requestedDays]): AnnualLeaveBalanceImpact => {
      const account = ensureAnnualAccount(database, input.employeeId, year);
      return {
        availableDays: availableAnnualDays(
          database,
          input.employeeId,
          year,
          account.entitlement_days,
        ),
        requestedDays,
        year,
      };
    });
  if (
    balances.some((balance) => balance.availableDays < balance.requestedDays)
  ) {
    return { kind: "insufficient_annual_leave", balances };
  }
  return { kind: "ok", balances };
}

/** Restores the exact debit entries made for the approved request cycle. */
export function creditAnnualLeaveRequest(
  database: DatabaseSync,
  input: {
    actorUserId: string;
    approvalCycle: number;
    note: string;
    requestId: string;
  },
): void {
  const debits = database
    .prepare(
      `
        select id, leave_year, days_delta
        from annual_leave_ledger
        where leave_request_id = ? and approval_cycle = ?
          and entry_type = 'request_debit'
        order by leave_year
      `,
    )
    .all(input.requestId, input.approvalCycle) as unknown as AnnualDebitRow[];
  if (debits.length === 0) {
    // Legacy approved rows may predate roster links and accounting snapshots.
    return;
  }

  const insertCredit = database.prepare(`
    insert into annual_leave_ledger (
      id, employee_id, leave_year, entry_type, days_delta, leave_request_id,
      approval_cycle, reversal_of_entry_id, actor_user_id, note
    )
    select ?, employee_id, leave_year, 'request_credit', -days_delta,
      leave_request_id, approval_cycle, id, ?, ?
    from annual_leave_ledger
    where id = ? and entry_type = 'request_debit'
  `);
  const incrementAccount = database.prepare(`
    update annual_leave_accounts
    set version = version + 1
    where employee_id = ? and leave_year = ?
  `);
  for (const debit of debits) {
    const inserted = insertCredit.run(
      randomUUID(),
      input.actorUserId,
      input.note,
      debit.id,
    );
    if (inserted.changes !== 1) {
      throw new Error("Annual leave debit could not be restored");
    }
    const debitOwner = database
      .prepare("select employee_id from annual_leave_ledger where id = ?")
      .get(debit.id) as { employee_id: string };
    incrementAccount.run(debitOwner.employee_id, debit.leave_year);
  }
}

const balanceProjectionSql = `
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
      from annual_leave_ledger ledger
      where ledger.employee_id = employee.id and ledger.leave_year = @year
    ), 0) as ledger_delta,
    coalesce((
      select sum(ledger.days_delta)
      from annual_leave_ledger ledger
      where ledger.employee_id = employee.id and ledger.leave_year = @year
        and ledger.entry_type = 'manual_adjustment'
    ), 0) as manual_delta,
    coalesce((
      select sum(ledger.days_delta)
      from annual_leave_ledger ledger
      where ledger.employee_id = employee.id and ledger.leave_year = @year
        and ledger.entry_type in ('request_debit', 'request_credit')
    ), 0) as request_delta,
    coalesce((
      select count(*)
      from annual_leave_request_dates request_date
      join leave_requests request
        on request.id = request_date.leave_request_id
        and request.approval_cycle = request_date.approval_cycle
      where request_date.employee_id = employee.id
        and request_date.leave_year = @year
        and request.status = 'pending'
        and request.leave_category_code = 'annual_leave'
    ), 0) as pending_days
  from employees employee
  join departments department on department.code = employee.department_code
  left join annual_leave_accounts account
    on account.employee_id = employee.id and account.leave_year = @year
`;

function mapBalance(row: BalanceRow, year: number): AnnualLeaveBalanceSummary {
  const entitlementDays = row.entitlement_days;
  return {
    adjustmentDays: row.manual_delta,
    availableDays: entitlementDays + row.ledger_delta,
    departmentCode: row.department_code,
    departmentName: row.department_name,
    employeeEmail: row.employee_email,
    employeeId: row.employee_id,
    employeeName: row.employee_name,
    entitlementDays,
    isActive: row.is_active === 1,
    pendingDays: row.pending_days,
    usedDays: -row.request_delta,
    version: row.version,
    year,
  };
}

function selectBalanceRows(
  database: DatabaseSync,
  year: number,
  employeeId: string | null = null,
): BalanceRow[] {
  const where = employeeId === null ? "" : "where employee.id = @employeeId";
  return database
    .prepare(
      `${balanceProjectionSql} ${where}
       order by department.name, employee.display_name, employee.id`,
    )
    .all(
      employeeId === null ? { year } : { employeeId, year },
    ) as unknown as BalanceRow[];
}

export function listAnnualLeaveBalances(
  database: DatabaseSync,
  query: { year: number },
): AnnualLeaveBalanceSummary[];
export function listAnnualLeaveBalances(
  database: PostgresClient,
  query: { year: number },
): Promise<AnnualLeaveBalanceSummary[]>;
export function listAnnualLeaveBalances(
  database: DatabaseSync | PostgresClient,
  query: { year: number },
): AnnualLeaveBalanceSummary[] | Promise<AnnualLeaveBalanceSummary[]> {
  if (isPostgresDatabase(database)) {
    return listAnnualLeaveBalancesPostgres(database, query);
  }
  return selectBalanceRows(database, query.year).map((row) =>
    mapBalance(row, query.year),
  );
}

function mapLedger(row: LedgerRow): AnnualLeaveLedgerEntry {
  return {
    actorEmail: row.actor_email,
    actorName: row.actor_name,
    actorUserId: row.actor_user_id,
    approvalCycle: row.approval_cycle,
    createdAt: row.created_at,
    daysDelta: row.days_delta,
    employeeId: row.employee_id,
    entryType: row.entry_type,
    id: row.id,
    leaveRequestId: row.leave_request_id,
    note: row.note,
    reversalOfEntryId: row.reversal_of_entry_id,
    year: row.leave_year,
  };
}

function selectEmployeeDetail(
  database: DatabaseSync,
  employeeId: string,
  year: number,
): AnnualLeaveEmployeeDetail | null {
  const balanceRow = selectBalanceRows(database, year, employeeId)[0];
  if (!balanceRow) return null;
  const ledger = database
    .prepare(
      `
        select ledger.id, ledger.employee_id, ledger.leave_year,
          ledger.entry_type, ledger.days_delta, ledger.leave_request_id,
          ledger.approval_cycle, ledger.reversal_of_entry_id,
          ledger.actor_user_id, ledger.note, ledger.created_at,
          actor.display_name as actor_name, actor.email as actor_email
        from annual_leave_ledger ledger
        left join users actor on actor.id = ledger.actor_user_id
        where ledger.employee_id = ? and ledger.leave_year = ?
        order by ledger.created_at desc, ledger.id desc
      `,
    )
    .all(employeeId, year) as unknown as LedgerRow[];
  return {
    balance: mapBalance(balanceRow, year),
    ledger: ledger.map(mapLedger),
  };
}

export function getAnnualLeaveEmployeeDetail(
  database: DatabaseSync,
  employeeId: string,
  year: number,
): AnnualLeaveEmployeeDetail | null;
export function getAnnualLeaveEmployeeDetail(
  database: PostgresClient,
  employeeId: string,
  year: number,
): Promise<AnnualLeaveEmployeeDetail | null>;
export function getAnnualLeaveEmployeeDetail(
  database: DatabaseSync | PostgresClient,
  employeeId: string,
  year: number,
):
  AnnualLeaveEmployeeDetail | null | Promise<AnnualLeaveEmployeeDetail | null> {
  if (isPostgresDatabase(database)) {
    return getAnnualLeaveEmployeeDetailPostgres(database, employeeId, year);
  }
  return selectEmployeeDetail(database, employeeId, year);
}

export function adjustAnnualLeaveBalance(
  database: DatabaseSync,
  actorUserId: string,
  employeeId: string,
  input: AnnualLeaveAdjustmentInput,
): AnnualLeaveAdjustmentResult;
export function adjustAnnualLeaveBalance(
  database: PostgresClient,
  actorUserId: string,
  employeeId: string,
  input: AnnualLeaveAdjustmentInput,
): Promise<AnnualLeaveAdjustmentResult>;
export function adjustAnnualLeaveBalance(
  database: DatabaseSync | PostgresClient,
  actorUserId: string,
  employeeId: string,
  input: AnnualLeaveAdjustmentInput,
): AnnualLeaveAdjustmentResult | Promise<AnnualLeaveAdjustmentResult> {
  if (isPostgresDatabase(database)) {
    return adjustAnnualLeaveBalancePostgres(
      database,
      actorUserId,
      employeeId,
      input,
    );
  }

  database.exec("begin immediate");
  try {
    const employee = database
      .prepare("select id from employees where id = ?")
      .get(employeeId) as { id: string } | undefined;
    if (!employee) {
      database.exec("rollback");
      return { kind: "not_found" };
    }
    const account = ensureAnnualAccount(database, employeeId, input.year);
    const version = database
      .prepare(
        `select version from annual_leave_accounts
         where employee_id = ? and leave_year = ?`,
      )
      .get(employeeId, input.year) as { version: number };
    if (version.version !== input.version) {
      database.exec("rollback");
      return { kind: "conflict" };
    }
    const availableDays = availableAnnualDays(
      database,
      employeeId,
      input.year,
      account.entitlement_days,
    );
    if (availableDays + input.daysDelta < 0) {
      database.exec("rollback");
      return { availableDays, kind: "insufficient_balance" };
    }

    database
      .prepare(
        `
          insert into annual_leave_ledger (
            id, employee_id, leave_year, entry_type, days_delta,
            actor_user_id, note
          ) values (?, ?, ?, 'manual_adjustment', ?, ?, ?)
        `,
      )
      .run(
        randomUUID(),
        employeeId,
        input.year,
        input.daysDelta,
        actorUserId,
        input.note,
      );
    const updated = database
      .prepare(
        `
          update annual_leave_accounts
          set version = version + 1
          where employee_id = ? and leave_year = ? and version = ?
        `,
      )
      .run(employeeId, input.year, input.version);
    if (updated.changes !== 1) {
      database.exec("rollback");
      return { kind: "conflict" };
    }
    const detail = selectEmployeeDetail(database, employeeId, input.year);
    if (!detail) throw new Error("Adjusted annual leave account disappeared");
    database.exec("commit");
    return { detail, kind: "ok" };
  } catch (error) {
    try {
      database.exec("rollback");
    } catch {
      // The transaction may already have been rolled back above.
    }
    throw error;
  }
}

export function getAnnualLeaveRequestImpacts(
  database: DatabaseSync,
  input: {
    approvalCycle: number;
    employeeId: string;
    requestId: string;
    status: "approved" | "cancelled" | "pending" | "rejected";
  },
): AnnualLeaveImpact[];
export function getAnnualLeaveRequestImpacts(
  database: PostgresClient,
  input: {
    approvalCycle: number;
    employeeId: string;
    requestId: string;
    status: "approved" | "cancelled" | "pending" | "rejected";
  },
): Promise<AnnualLeaveImpact[]>;
export function getAnnualLeaveRequestImpacts(
  database: DatabaseSync | PostgresClient,
  input: {
    approvalCycle: number;
    employeeId: string;
    requestId: string;
    status: "approved" | "cancelled" | "pending" | "rejected";
  },
): AnnualLeaveImpact[] | Promise<AnnualLeaveImpact[]> {
  if (isPostgresDatabase(database)) {
    return getAnnualLeaveRequestImpactsPostgres(database, input);
  }
  const charges = database
    .prepare(
      `
        select leave_year, count(*) as charge_days
        from annual_leave_request_dates
        where leave_request_id = ? and approval_cycle = ?
        group by leave_year
        order by leave_year
      `,
    )
    .all(input.requestId, input.approvalCycle) as unknown as Array<{
    charge_days: number;
    leave_year: number;
  }>;
  return charges.flatMap((charge): AnnualLeaveImpact[] => {
    const balanceRow = selectBalanceRows(
      database,
      charge.leave_year,
      input.employeeId,
    )[0];
    if (!balanceRow) return [];
    const balance = mapBalance(balanceRow, charge.leave_year);
    const availableAfterApproval =
      input.status === "pending"
        ? balance.availableDays - charge.charge_days
        : balance.availableDays;
    return [
      {
        adjustmentDays: balance.adjustmentDays,
        availableAfterApproval,
        availableDays: balance.availableDays,
        chargeDays: charge.charge_days,
        entitlementDays: balance.entitlementDays,
        insufficient: input.status === "pending" && availableAfterApproval < 0,
        pendingDays: balance.pendingDays,
        usedDays: balance.usedDays,
        year: balance.year,
      },
    ];
  });
}
