import { randomUUID } from "node:crypto";

import type {
  PostgresClient,
  PostgresTransaction,
} from "@/lib/database/postgres";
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

type Sql = PostgresClient | PostgresTransaction;

interface AccountRow {
  entitlement_minutes: number;
  version: number;
}

interface ChargeRow {
  allowance_month: Date | string;
  requested_minutes: number | string;
}

interface DebitRow {
  allowance_month: Date | string;
  employee_id: string;
  id: string;
  minutes_delta: number;
}

interface BalanceRow {
  allowance_month: Date | string;
  department_code: string;
  department_name: string;
  employee_email: string;
  employee_id: string;
  employee_name: string;
  entitlement_minutes: number;
  is_active: boolean;
  ledger_delta: number | string;
  manual_delta: number | string;
  pending_minutes: number | string;
  request_delta: number | string;
  version: number;
}

interface LedgerRow {
  actor_email: string | null;
  actor_name: string | null;
  actor_user_id: string | null;
  allowance_month: Date | string;
  approval_cycle: number | null;
  created_at: Date | string;
  employee_id: string;
  entry_type: ExcuseBalanceLedgerEntryType;
  id: string;
  leave_request_id: string | null;
  minutes_delta: number;
  note: string | null;
  reversal_of_entry_id: string | null;
}

function asMonth(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString().slice(0, 7)
    : value.slice(0, 7);
}

function asIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function monthDate(month: string): string {
  return `${month}-01`;
}

async function ensureAccount(
  sql: PostgresTransaction,
  employeeId: string,
  month: string,
): Promise<void> {
  await sql`
    insert into public.excuse_balance_accounts (
      employee_id, allowance_month, entitlement_minutes
    ) values (
      ${employeeId}, ${monthDate(month)}::date,
      ${EXCUSE_MONTHLY_ENTITLEMENT_MINUTES}
    )
    on conflict (employee_id, allowance_month) do nothing
  `;
}

async function lockAccount(
  sql: PostgresTransaction,
  employeeId: string,
  month: string,
): Promise<AccountRow> {
  await ensureAccount(sql, employeeId, month);
  const rows = await sql<AccountRow[]>`
    select entitlement_minutes, version
    from public.excuse_balance_accounts
    where employee_id = ${employeeId}
      and allowance_month = ${monthDate(month)}::date
    for update
  `;
  const account = rows[0];
  if (!account) throw new Error("Excuse balance account could not be locked");
  return account;
}

async function availableMinutes(
  sql: PostgresTransaction,
  employeeId: string,
  month: string,
  entitlementMinutes: number,
): Promise<number> {
  const rows = await sql<Array<{ balance_delta: number | string }>>`
    select coalesce(sum(minutes_delta), 0) as balance_delta
    from public.excuse_balance_ledger
    where employee_id = ${employeeId}
      and allowance_month = ${monthDate(month)}::date
  `;
  return entitlementMinutes + Number(rows[0]?.balance_delta ?? 0);
}

async function requestCharges(
  sql: Sql,
  requestId: string,
  approvalCycle: number,
): Promise<ChargeRow[]> {
  return sql<ChargeRow[]>`
    select allowance_month, sum(minutes)::integer as requested_minutes
    from public.excuse_request_charges
    where leave_request_id = ${requestId}
      and approval_cycle = ${approvalCycle}
    group by allowance_month
    order by allowance_month
  `;
}

export async function insertExcuseRequestSnapshotPostgres(
  sql: PostgresTransaction,
  input: ExcuseRequestSnapshotInput,
): Promise<void> {
  await sql`
    insert into public.excuse_request_charges (
      leave_request_id, approval_cycle, allowance_month, employee_id, minutes
    ) values (
      ${input.requestId}, ${input.approvalCycle}, ${monthDate(input.month)}::date,
      ${input.employeeId}, ${input.minutes}
    )
  `;
}

export async function copyExcuseRequestSnapshotCyclePostgres(
  sql: PostgresTransaction,
  input: { fromCycle: number; requestId: string; toCycle: number },
): Promise<void> {
  await sql`
    insert into public.excuse_request_charges (
      leave_request_id, approval_cycle, allowance_month, employee_id, minutes
    )
    select leave_request_id, ${input.toCycle}, allowance_month, employee_id,
      minutes
    from public.excuse_request_charges
    where leave_request_id = ${input.requestId}
      and approval_cycle = ${input.fromCycle}
  `;
}

/**
 * Validates a snapshotted excuse request without writing a ledger entry.
 * The approval transaction keeps the account row locked through the caller's
 * HR-stage action or final director decision.
 */
export async function validateExcuseRequestDebitPostgres(
  sql: PostgresTransaction,
  input: {
    approvalCycle: number;
    employeeId: string | null;
    requestId: string;
  },
): Promise<ExcuseBalanceDebitResult> {
  if (!input.employeeId) return { kind: "excuse_employee_required" };
  const charges = await requestCharges(
    sql,
    input.requestId,
    input.approvalCycle,
  );
  if (charges.length === 0) return { kind: "excuse_employee_required" };

  const balances: Array<{
    account: AccountRow;
    availableMinutes: number;
    month: string;
    requestedMinutes: number;
  }> = [];
  for (const charge of charges) {
    const month = asMonth(charge.allowance_month);
    const account = await lockAccount(sql, input.employeeId, month);
    balances.push({
      account,
      availableMinutes: await availableMinutes(
        sql,
        input.employeeId,
        month,
        Number(account.entitlement_minutes),
      ),
      month,
      requestedMinutes: Number(charge.requested_minutes),
    });
  }

  const insufficient = balances.find(
    (balance) => balance.availableMinutes < balance.requestedMinutes,
  );
  if (insufficient) {
    return {
      balance: {
        availableMinutes: insufficient.availableMinutes,
        month: insufficient.month,
        requestedMinutes: insufficient.requestedMinutes,
      },
      kind: "insufficient_excuse_balance",
    };
  }

  const first = balances[0]!;
  return {
    balance: {
      availableMinutes: first.availableMinutes,
      month: first.month,
      requestedMinutes: first.requestedMinutes,
    },
    kind: "ok",
  };
}

/** Caller keeps this transaction open through the final status/audit writes. */
export async function debitExcuseRequestPostgres(
  sql: PostgresTransaction,
  input: {
    actorUserId: string;
    approvalCycle: number;
    employeeId: string | null;
    note: string | null;
    requestId: string;
  },
): Promise<ExcuseBalanceDebitResult> {
  const validation = await validateExcuseRequestDebitPostgres(sql, input);
  if (validation.kind !== "ok") return validation;

  const balances = [validation.balance];
  for (const balance of balances) {
    await sql`
      insert into public.excuse_balance_ledger (
        id, employee_id, allowance_month, entry_type, minutes_delta,
        leave_request_id, approval_cycle, actor_user_id, note
      ) values (
        ${randomUUID()}, ${input.employeeId}, ${monthDate(balance.month)}::date,
        'request_debit', ${-balance.requestedMinutes}, ${input.requestId},
        ${input.approvalCycle}, ${input.actorUserId}, ${input.note}
      )
    `;
    await sql`
      update public.excuse_balance_accounts
      set version = version + 1
      where employee_id = ${input.employeeId}
        and allowance_month = ${monthDate(balance.month)}::date
    `;
  }

  return validation;
}

/** Caller keeps this transaction open through approved cancellation writes. */
export async function creditExcuseRequestPostgres(
  sql: PostgresTransaction,
  input: {
    actorUserId: string;
    approvalCycle: number;
    note: string;
    requestId: string;
  },
): Promise<void> {
  const debits = await sql<DebitRow[]>`
    select id, employee_id, allowance_month, minutes_delta
    from public.excuse_balance_ledger
    where leave_request_id = ${input.requestId}
      and approval_cycle = ${input.approvalCycle}
      and entry_type = 'request_debit'
    order by allowance_month
  `;
  for (const debit of debits) {
    await lockAccount(sql, debit.employee_id, asMonth(debit.allowance_month));
  }
  for (const debit of debits) {
    const month = asMonth(debit.allowance_month);
    await sql`
      insert into public.excuse_balance_ledger (
        id, employee_id, allowance_month, entry_type, minutes_delta,
        leave_request_id, approval_cycle, reversal_of_entry_id,
        actor_user_id, note
      ) values (
        ${randomUUID()}, ${debit.employee_id}, ${monthDate(month)}::date,
        'request_credit', ${-Number(debit.minutes_delta)}, ${input.requestId},
        ${input.approvalCycle}, ${debit.id}, ${input.actorUserId}, ${input.note}
      )
    `;
    await sql`
      update public.excuse_balance_accounts
      set version = version + 1
      where employee_id = ${debit.employee_id}
        and allowance_month = ${monthDate(month)}::date
    `;
  }
}

function mapBalance(row: BalanceRow): ExcuseBalanceSummary {
  const entitlementMinutes = Number(row.entitlement_minutes);
  const requestDelta = Number(row.request_delta);
  return {
    adjustmentMinutes: Number(row.manual_delta),
    availableMinutes: entitlementMinutes + Number(row.ledger_delta),
    departmentCode: row.department_code,
    departmentName: row.department_name,
    employeeEmail: row.employee_email,
    employeeId: row.employee_id,
    employeeName: row.employee_name,
    entitlementMinutes,
    isActive: row.is_active,
    month: asMonth(row.allowance_month),
    pendingMinutes: Number(row.pending_minutes),
    usedMinutes: requestDelta === 0 ? 0 : -requestDelta,
    version: Number(row.version),
  };
}

async function selectBalanceRows(
  sql: Sql,
  month: string,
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
      ${monthDate(month)}::date as allowance_month,
      coalesce(account.entitlement_minutes,
        ${EXCUSE_MONTHLY_ENTITLEMENT_MINUTES}) as entitlement_minutes,
      coalesce(account.version, 1) as version,
      coalesce((
        select sum(ledger.minutes_delta)
        from public.excuse_balance_ledger ledger
        where ledger.employee_id = employee.id
          and ledger.allowance_month = ${monthDate(month)}::date
      ), 0) as ledger_delta,
      coalesce((
        select sum(ledger.minutes_delta)
        from public.excuse_balance_ledger ledger
        where ledger.employee_id = employee.id
          and ledger.allowance_month = ${monthDate(month)}::date
          and ledger.entry_type = 'manual_adjustment'
      ), 0) as manual_delta,
      coalesce((
        select sum(ledger.minutes_delta)
        from public.excuse_balance_ledger ledger
        where ledger.employee_id = employee.id
          and ledger.allowance_month = ${monthDate(month)}::date
          and ledger.entry_type in ('request_debit', 'request_credit')
      ), 0) as request_delta,
      coalesce((
        select sum(charge.minutes)
        from public.excuse_request_charges charge
        join public.leave_requests request
          on request.id = charge.leave_request_id
          and request.approval_cycle = charge.approval_cycle
        where charge.employee_id = employee.id
          and charge.allowance_month = ${monthDate(month)}::date
          and request.status = 'pending'
          and request.request_kind = 'excuse'
      ), 0) as pending_minutes
    from public.employees employee
    join public.departments department
      on department.code = employee.department_code
    left join public.excuse_balance_accounts account
      on account.employee_id = employee.id
      and account.allowance_month = ${monthDate(month)}::date
    where (${employeeId}::text is null or employee.id = ${employeeId})
    order by department.name, employee.display_name, employee.id
  `;
}

export async function getExcuseBalanceSummaryPostgres(
  sql: PostgresClient,
  query: { month: string },
): Promise<ExcuseBalanceSummary[]> {
  return (await selectBalanceRows(sql, query.month)).map(mapBalance);
}

function mapLedger(row: LedgerRow): ExcuseBalanceLedgerEntry {
  return {
    actorEmail: row.actor_email,
    actorName: row.actor_name,
    actorUserId: row.actor_user_id,
    approvalCycle: row.approval_cycle,
    createdAt: asIso(row.created_at),
    employeeId: row.employee_id,
    entryType: row.entry_type,
    id: row.id,
    leaveRequestId: row.leave_request_id,
    minutesDelta: Number(row.minutes_delta),
    month: asMonth(row.allowance_month),
    note: row.note,
    reversalOfEntryId: row.reversal_of_entry_id,
  };
}

async function selectEmployeeDetail(
  sql: Sql,
  employeeId: string,
  month: string,
): Promise<EmployeeExcuseBalance | null> {
  const balanceRow = (await selectBalanceRows(sql, month, employeeId))[0];
  if (!balanceRow) return null;
  const ledger = await sql<LedgerRow[]>`
    select ledger.id, ledger.employee_id, ledger.allowance_month,
      ledger.entry_type, ledger.minutes_delta, ledger.leave_request_id,
      ledger.approval_cycle, ledger.reversal_of_entry_id,
      ledger.actor_user_id, ledger.note, ledger.created_at,
      actor.display_name as actor_name, actor.email as actor_email
    from public.excuse_balance_ledger ledger
    left join public.users actor on actor.id = ledger.actor_user_id
    where ledger.employee_id = ${employeeId}
      and ledger.allowance_month = ${monthDate(month)}::date
    order by ledger.created_at desc, ledger.id desc
  `;
  return { balance: mapBalance(balanceRow), ledger: ledger.map(mapLedger) };
}

export async function getEmployeeExcuseBalancePostgres(
  sql: PostgresClient,
  employeeId: string,
  month: string,
): Promise<EmployeeExcuseBalance | null> {
  return selectEmployeeDetail(sql, employeeId, month);
}

export async function createExcuseBalanceAdjustmentPostgres(
  sql: PostgresClient,
  actorUserId: string,
  employeeId: string,
  input: ExcuseBalanceAdjustmentInput,
): Promise<ExcuseBalanceAdjustmentResult> {
  return sql.begin(async (transaction) => {
    const employees = await transaction<Array<{ id: string }>>`
      select id from public.employees where id = ${employeeId} limit 1
    `;
    if (!employees[0]) return { kind: "not_found" } as const;

    const account = await lockAccount(transaction, employeeId, input.month);
    if (Number(account.version) !== input.version) {
      return { kind: "conflict" } as const;
    }
    const available = await availableMinutes(
      transaction,
      employeeId,
      input.month,
      Number(account.entitlement_minutes),
    );
    if (available + input.minutesDelta < 0) {
      return {
        availableMinutes: available,
        kind: "insufficient_balance",
      } as const;
    }

    await transaction`
      insert into public.excuse_balance_ledger (
        id, employee_id, allowance_month, entry_type, minutes_delta,
        actor_user_id, note
      ) values (
        ${randomUUID()}, ${employeeId}, ${monthDate(input.month)}::date,
        'manual_adjustment', ${input.minutesDelta}, ${actorUserId}, ${input.note}
      )
    `;
    const updated = await transaction<Array<{ version: number }>>`
      update public.excuse_balance_accounts
      set version = version + 1
      where employee_id = ${employeeId}
        and allowance_month = ${monthDate(input.month)}::date
        and version = ${input.version}
      returning version
    `;
    if (updated.length !== 1) {
      throw new Error("Excuse balance account changed after it was locked");
    }
    const detail = await selectEmployeeDetail(
      transaction,
      employeeId,
      input.month,
    );
    if (!detail) throw new Error("Adjusted excuse balance disappeared");
    return { detail, kind: "ok" } as const;
  });
}

export async function getExcuseRequestImpactPostgres(
  sql: Sql,
  input: {
    approvalCycle: number;
    employeeId: string;
    requestId: string;
    status: "approved" | "cancelled" | "pending" | "rejected";
  },
): Promise<ExcuseBalanceImpact | null> {
  const charge = (
    await requestCharges(sql, input.requestId, input.approvalCycle)
  )[0];
  if (!charge) return null;
  const month = asMonth(charge.allowance_month);
  const balanceRow = (await selectBalanceRows(sql, month, input.employeeId))[0];
  if (!balanceRow) return null;
  const balance = mapBalance(balanceRow);
  const requestedMinutes = Number(charge.requested_minutes);
  const availableAfterApproval =
    input.status === "pending"
      ? balance.availableMinutes - requestedMinutes
      : balance.availableMinutes;
  return {
    adjustmentMinutes: balance.adjustmentMinutes,
    availableAfterApproval,
    availableMinutes: balance.availableMinutes,
    entitlementMinutes: balance.entitlementMinutes,
    insufficient: input.status === "pending" && availableAfterApproval < 0,
    month,
    pendingMinutes: balance.pendingMinutes,
    requestedMinutes,
    usedMinutes: balance.usedMinutes,
  };
}
