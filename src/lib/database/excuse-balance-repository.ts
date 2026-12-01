import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { PostgresClient } from "@/lib/database/postgres";
import {
  createExcuseBalanceAdjustmentPostgres,
  getEmployeeExcuseBalancePostgres,
  getExcuseBalanceSummaryPostgres,
} from "@/lib/database/postgres-excuse-balance-repository";
import { isPostgresDatabase } from "@/lib/database/runtime-database";
import {
  EXCUSE_MONTHLY_ENTITLEMENT_MINUTES,
  type EmployeeExcuseBalance,
  type ExcuseBalanceAdjustmentInput,
  type ExcuseBalanceAdjustmentResult,
  type ExcuseBalanceDebitResult,
  type ExcuseBalanceImpact,
  type ExcuseBalanceLedgerEntry,
  type ExcuseBalanceLedgerEntryType,
  type ExcuseBalanceSummary,
  type ExcuseRequestSnapshotInput,
} from "@/lib/domain/excuse-balance";

interface AccountRow {
  entitlement_minutes: number;
  version: number;
}

interface ChargeRow {
  allowance_month: string;
  requested_minutes: number;
}

interface DebitRow {
  allowance_month: string;
  employee_id: string;
  id: string;
  minutes_delta: number;
}

interface BalanceRow {
  allowance_month: string;
  department_code: string;
  department_name: string;
  employee_email: string;
  employee_id: string;
  employee_name: string;
  entitlement_minutes: number;
  is_active: number;
  ledger_delta: number;
  manual_delta: number;
  pending_minutes: number;
  request_delta: number;
  version: number;
}

interface LedgerRow {
  actor_email: string | null;
  actor_name: string | null;
  actor_user_id: string | null;
  allowance_month: string;
  approval_cycle: number | null;
  created_at: string;
  employee_id: string;
  entry_type: ExcuseBalanceLedgerEntryType;
  id: string;
  leave_request_id: string | null;
  minutes_delta: number;
  note: string | null;
  reversal_of_entry_id: string | null;
}

function ensureAccount(
  database: DatabaseSync,
  employeeId: string,
  month: string,
): AccountRow {
  database
    .prepare(
      `insert or ignore into excuse_balance_accounts (
        employee_id, allowance_month, entitlement_minutes
      ) values (?, ?, ?)`,
    )
    .run(employeeId, month, EXCUSE_MONTHLY_ENTITLEMENT_MINUTES);
  const account = database
    .prepare(
      `select entitlement_minutes, version
       from excuse_balance_accounts
       where employee_id = ? and allowance_month = ?`,
    )
    .get(employeeId, month) as AccountRow | undefined;
  if (!account) throw new Error("Excuse balance account could not be created");
  return account;
}

function availableMinutes(
  database: DatabaseSync,
  employeeId: string,
  month: string,
  entitlementMinutes: number,
): number {
  const row = database
    .prepare(
      `select coalesce(sum(minutes_delta), 0) as balance_delta
       from excuse_balance_ledger
       where employee_id = ? and allowance_month = ?`,
    )
    .get(employeeId, month) as { balance_delta: number };
  return entitlementMinutes + row.balance_delta;
}

function requestCharges(
  database: DatabaseSync,
  requestId: string,
  approvalCycle: number,
): ChargeRow[] {
  return database
    .prepare(
      `select allowance_month, sum(minutes) as requested_minutes
       from excuse_request_charges
       where leave_request_id = ? and approval_cycle = ?
       group by allowance_month
       order by allowance_month`,
    )
    .all(requestId, approvalCycle) as unknown as ChargeRow[];
}

export function insertExcuseRequestSnapshot(
  database: DatabaseSync,
  input: ExcuseRequestSnapshotInput,
): void {
  database
    .prepare(
      `insert into excuse_request_charges (
        leave_request_id, approval_cycle, allowance_month, employee_id, minutes
      ) values (?, ?, ?, ?, ?)`,
    )
    .run(
      input.requestId,
      input.approvalCycle,
      input.month,
      input.employeeId,
      input.minutes,
    );
}

export function copyExcuseRequestSnapshotCycle(
  database: DatabaseSync,
  input: { fromCycle: number; requestId: string; toCycle: number },
): void {
  database
    .prepare(
      `insert into excuse_request_charges (
        leave_request_id, approval_cycle, allowance_month, employee_id, minutes
      )
      select leave_request_id, ?, allowance_month, employee_id, minutes
      from excuse_request_charges
      where leave_request_id = ? and approval_cycle = ?`,
    )
    .run(input.toCycle, input.requestId, input.fromCycle);
}

/**
 * Validates a snapshotted excuse request without writing a ledger entry.
 * The caller must already own the approval transaction so the same account
 * rows remain locked through an HR decision or final director approval.
 */
export function validateExcuseRequestDebit(
  database: DatabaseSync,
  input: {
    approvalCycle: number;
    employeeId: string | null;
    requestId: string;
  },
): ExcuseBalanceDebitResult {
  if (!input.employeeId) return { kind: "excuse_employee_required" };
  const charges = requestCharges(
    database,
    input.requestId,
    input.approvalCycle,
  );
  if (charges.length === 0) return { kind: "excuse_employee_required" };

  const balances = charges.map((charge) => {
    const account = ensureAccount(
      database,
      input.employeeId!,
      charge.allowance_month,
    );
    return {
      availableMinutes: availableMinutes(
        database,
        input.employeeId!,
        charge.allowance_month,
        account.entitlement_minutes,
      ),
      month: charge.allowance_month,
      requestedMinutes: charge.requested_minutes,
    };
  });
  const insufficient = balances.find(
    (balance) => balance.availableMinutes < balance.requestedMinutes,
  );
  if (insufficient) {
    return { balance: insufficient, kind: "insufficient_excuse_balance" };
  }

  return { balance: balances[0]!, kind: "ok" };
}

/** Caller must own the same write transaction as the final approval. */
export function debitExcuseRequest(
  database: DatabaseSync,
  input: {
    actorUserId: string;
    approvalCycle: number;
    employeeId: string | null;
    note: string | null;
    requestId: string;
  },
): ExcuseBalanceDebitResult {
  const validation = validateExcuseRequestDebit(database, input);
  if (validation.kind !== "ok") return validation;

  const insert = database.prepare(
    `insert into excuse_balance_ledger (
      id, employee_id, allowance_month, entry_type, minutes_delta,
      leave_request_id, approval_cycle, actor_user_id, note
    ) values (?, ?, ?, 'request_debit', ?, ?, ?, ?, ?)`,
  );
  const increment = database.prepare(
    `update excuse_balance_accounts set version = version + 1
     where employee_id = ? and allowance_month = ?`,
  );
  const balances = [validation.balance];
  for (const balance of balances) {
    insert.run(
      randomUUID(),
      input.employeeId,
      balance.month,
      -balance.requestedMinutes,
      input.requestId,
      input.approvalCycle,
      input.actorUserId,
      input.note,
    );
    increment.run(input.employeeId, balance.month);
  }
  return { balance: balances[0]!, kind: "ok" };
}

/** Caller must own the same write transaction as approved cancellation. */
export function creditExcuseRequest(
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
      `select id, employee_id, allowance_month, minutes_delta
       from excuse_balance_ledger
       where leave_request_id = ? and approval_cycle = ?
         and entry_type = 'request_debit'
       order by allowance_month`,
    )
    .all(input.requestId, input.approvalCycle) as unknown as DebitRow[];
  const insert = database.prepare(
    `insert into excuse_balance_ledger (
      id, employee_id, allowance_month, entry_type, minutes_delta,
      leave_request_id, approval_cycle, reversal_of_entry_id,
      actor_user_id, note
    ) values (?, ?, ?, 'request_credit', ?, ?, ?, ?, ?, ?)`,
  );
  const increment = database.prepare(
    `update excuse_balance_accounts set version = version + 1
     where employee_id = ? and allowance_month = ?`,
  );
  for (const debit of debits) {
    ensureAccount(database, debit.employee_id, debit.allowance_month);
    insert.run(
      randomUUID(),
      debit.employee_id,
      debit.allowance_month,
      -debit.minutes_delta,
      input.requestId,
      input.approvalCycle,
      debit.id,
      input.actorUserId,
      input.note,
    );
    increment.run(debit.employee_id, debit.allowance_month);
  }
}

function mapBalance(row: BalanceRow): ExcuseBalanceSummary {
  const requestDelta = Number(row.request_delta);
  return {
    adjustmentMinutes: row.manual_delta,
    availableMinutes: row.entitlement_minutes + row.ledger_delta,
    departmentCode: row.department_code,
    departmentName: row.department_name,
    employeeEmail: row.employee_email,
    employeeId: row.employee_id,
    employeeName: row.employee_name,
    entitlementMinutes: row.entitlement_minutes,
    isActive: row.is_active === 1,
    month: row.allowance_month,
    pendingMinutes: row.pending_minutes,
    usedMinutes: requestDelta === 0 ? 0 : -requestDelta,
    version: row.version,
  };
}

function selectBalanceRows(
  database: DatabaseSync,
  month: string,
  employeeId: string | null = null,
): BalanceRow[] {
  return database
    .prepare(
      `select
        employee.id as employee_id,
        employee.display_name as employee_name,
        employee.email as employee_email,
        employee.department_code,
        department.name as department_name,
        employee.is_active,
        @month as allowance_month,
        coalesce(account.entitlement_minutes, 240) as entitlement_minutes,
        coalesce(account.version, 1) as version,
        coalesce((select sum(ledger.minutes_delta)
          from excuse_balance_ledger ledger
          where ledger.employee_id = employee.id
            and ledger.allowance_month = @month), 0) as ledger_delta,
        coalesce((select sum(ledger.minutes_delta)
          from excuse_balance_ledger ledger
          where ledger.employee_id = employee.id
            and ledger.allowance_month = @month
            and ledger.entry_type = 'manual_adjustment'), 0) as manual_delta,
        coalesce((select sum(ledger.minutes_delta)
          from excuse_balance_ledger ledger
          where ledger.employee_id = employee.id
            and ledger.allowance_month = @month
            and ledger.entry_type in ('request_debit', 'request_credit')),
          0) as request_delta,
        coalesce((select sum(charge.minutes)
          from excuse_request_charges charge
          join leave_requests request
            on request.id = charge.leave_request_id
            and request.approval_cycle = charge.approval_cycle
          where charge.employee_id = employee.id
            and charge.allowance_month = @month
            and request.status = 'pending'
            and request.request_kind = 'excuse'), 0) as pending_minutes
      from employees employee
      join departments department on department.code = employee.department_code
      left join excuse_balance_accounts account
        on account.employee_id = employee.id
        and account.allowance_month = @month
      where (@employeeId is null or employee.id = @employeeId)
      order by department.name, employee.display_name, employee.id`,
    )
    .all({ employeeId, month }) as unknown as BalanceRow[];
}

export function getExcuseBalanceSummary(
  database: DatabaseSync,
  query: { month: string },
): ExcuseBalanceSummary[];
export function getExcuseBalanceSummary(
  database: PostgresClient,
  query: { month: string },
): Promise<ExcuseBalanceSummary[]>;
export function getExcuseBalanceSummary(
  database: DatabaseSync | PostgresClient,
  query: { month: string },
): ExcuseBalanceSummary[] | Promise<ExcuseBalanceSummary[]> {
  return isPostgresDatabase(database)
    ? getExcuseBalanceSummaryPostgres(database, query)
    : selectBalanceRows(database, query.month).map(mapBalance);
}

function mapLedger(row: LedgerRow): ExcuseBalanceLedgerEntry {
  return {
    actorEmail: row.actor_email,
    actorName: row.actor_name,
    actorUserId: row.actor_user_id,
    approvalCycle: row.approval_cycle,
    createdAt: row.created_at,
    employeeId: row.employee_id,
    entryType: row.entry_type,
    id: row.id,
    leaveRequestId: row.leave_request_id,
    minutesDelta: row.minutes_delta,
    month: row.allowance_month,
    note: row.note,
    reversalOfEntryId: row.reversal_of_entry_id,
  };
}

function selectEmployeeDetail(
  database: DatabaseSync,
  employeeId: string,
  month: string,
): EmployeeExcuseBalance | null {
  const balance = selectBalanceRows(database, month, employeeId)[0];
  if (!balance) return null;
  const ledger = database
    .prepare(
      `select ledger.id, ledger.employee_id, ledger.allowance_month,
        ledger.entry_type, ledger.minutes_delta, ledger.leave_request_id,
        ledger.approval_cycle, ledger.reversal_of_entry_id,
        ledger.actor_user_id, ledger.note, ledger.created_at,
        actor.display_name as actor_name, actor.email as actor_email
      from excuse_balance_ledger ledger
      left join users actor on actor.id = ledger.actor_user_id
      where ledger.employee_id = ? and ledger.allowance_month = ?
      order by ledger.created_at desc, ledger.id desc`,
    )
    .all(employeeId, month) as unknown as LedgerRow[];
  return { balance: mapBalance(balance), ledger: ledger.map(mapLedger) };
}

export function getEmployeeExcuseBalance(
  database: DatabaseSync,
  employeeId: string,
  month: string,
): EmployeeExcuseBalance | null;
export function getEmployeeExcuseBalance(
  database: PostgresClient,
  employeeId: string,
  month: string,
): Promise<EmployeeExcuseBalance | null>;
export function getEmployeeExcuseBalance(
  database: DatabaseSync | PostgresClient,
  employeeId: string,
  month: string,
): EmployeeExcuseBalance | null | Promise<EmployeeExcuseBalance | null> {
  return isPostgresDatabase(database)
    ? getEmployeeExcuseBalancePostgres(database, employeeId, month)
    : selectEmployeeDetail(database, employeeId, month);
}

export function createExcuseBalanceAdjustment(
  database: DatabaseSync,
  actorUserId: string,
  employeeId: string,
  input: ExcuseBalanceAdjustmentInput,
): ExcuseBalanceAdjustmentResult;
export function createExcuseBalanceAdjustment(
  database: PostgresClient,
  actorUserId: string,
  employeeId: string,
  input: ExcuseBalanceAdjustmentInput,
): Promise<ExcuseBalanceAdjustmentResult>;
export function createExcuseBalanceAdjustment(
  database: DatabaseSync | PostgresClient,
  actorUserId: string,
  employeeId: string,
  input: ExcuseBalanceAdjustmentInput,
): ExcuseBalanceAdjustmentResult | Promise<ExcuseBalanceAdjustmentResult> {
  if (isPostgresDatabase(database)) {
    return createExcuseBalanceAdjustmentPostgres(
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
      .get(employeeId);
    if (!employee) {
      database.exec("rollback");
      return { kind: "not_found" };
    }
    const account = ensureAccount(database, employeeId, input.month);
    if (account.version !== input.version) {
      database.exec("rollback");
      return { kind: "conflict" };
    }
    const available = availableMinutes(
      database,
      employeeId,
      input.month,
      account.entitlement_minutes,
    );
    if (available + input.minutesDelta < 0) {
      database.exec("rollback");
      return { availableMinutes: available, kind: "insufficient_balance" };
    }
    database
      .prepare(
        `insert into excuse_balance_ledger (
          id, employee_id, allowance_month, entry_type, minutes_delta,
          actor_user_id, note
        ) values (?, ?, ?, 'manual_adjustment', ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        employeeId,
        input.month,
        input.minutesDelta,
        actorUserId,
        input.note,
      );
    const updated = database
      .prepare(
        `update excuse_balance_accounts set version = version + 1
         where employee_id = ? and allowance_month = ? and version = ?`,
      )
      .run(employeeId, input.month, input.version);
    if (updated.changes !== 1) {
      throw new Error("Excuse balance account changed after it was locked");
    }
    const detail = selectEmployeeDetail(database, employeeId, input.month);
    if (!detail) throw new Error("Adjusted excuse balance disappeared");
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

export function getExcuseRequestImpact(
  database: DatabaseSync,
  input: {
    approvalCycle: number;
    employeeId: string;
    requestId: string;
    status: "approved" | "cancelled" | "pending" | "rejected";
  },
): ExcuseBalanceImpact | null {
  const charge = requestCharges(
    database,
    input.requestId,
    input.approvalCycle,
  )[0];
  if (!charge) return null;
  const balanceRow = selectBalanceRows(
    database,
    charge.allowance_month,
    input.employeeId,
  )[0];
  if (!balanceRow) return null;
  const balance = mapBalance(balanceRow);
  const availableAfterApproval =
    input.status === "pending"
      ? balance.availableMinutes - charge.requested_minutes
      : balance.availableMinutes;
  return {
    adjustmentMinutes: balance.adjustmentMinutes,
    availableAfterApproval,
    availableMinutes: balance.availableMinutes,
    entitlementMinutes: balance.entitlementMinutes,
    insufficient: input.status === "pending" && availableAfterApproval < 0,
    month: charge.allowance_month,
    pendingMinutes: balance.pendingMinutes,
    requestedMinutes: charge.requested_minutes,
    usedMinutes: balance.usedMinutes,
  };
}
