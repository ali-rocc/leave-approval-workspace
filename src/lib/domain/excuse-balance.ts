import { z } from "zod";

export const EXCUSE_MONTHLY_ENTITLEMENT_MINUTES = 240;

export const EXCUSE_BALANCE_LEDGER_ENTRY_TYPES = [
  "request_debit",
  "request_credit",
  "manual_adjustment",
] as const;

export type ExcuseBalanceLedgerEntryType =
  (typeof EXCUSE_BALANCE_LEDGER_ENTRY_TYPES)[number];

export interface ExcuseBalanceSummary {
  adjustmentMinutes: number;
  availableMinutes: number;
  departmentCode: string;
  departmentName: string;
  employeeEmail: string;
  employeeId: string;
  employeeName: string;
  entitlementMinutes: number;
  isActive: boolean;
  month: string;
  pendingMinutes: number;
  usedMinutes: number;
  version: number;
}

export interface ExcuseBalanceLedgerEntry {
  actorEmail: string | null;
  actorName: string | null;
  actorUserId: string | null;
  approvalCycle: number | null;
  createdAt: string;
  employeeId: string;
  entryType: ExcuseBalanceLedgerEntryType;
  id: string;
  leaveRequestId: string | null;
  minutesDelta: number;
  month: string;
  note: string | null;
  reversalOfEntryId: string | null;
}

export interface EmployeeExcuseBalance {
  balance: ExcuseBalanceSummary;
  ledger: ExcuseBalanceLedgerEntry[];
}

export interface ExcuseBalanceImpact {
  adjustmentMinutes: number;
  availableAfterApproval: number;
  availableMinutes: number;
  entitlementMinutes: number;
  insufficient: boolean;
  month: string;
  pendingMinutes: number;
  requestedMinutes: number;
  usedMinutes: number;
}

export interface ExcuseBalanceAvailability {
  availableMinutes: number;
  month: string;
  requestedMinutes: number;
}

export interface ExcuseRequestSnapshotInput {
  approvalCycle: number;
  employeeId: string;
  minutes: number;
  month: string;
  requestId: string;
}

export type ExcuseBalanceDebitResult =
  | { balance: ExcuseBalanceAvailability; kind: "ok" }
  | {
      balance: ExcuseBalanceAvailability;
      kind: "insufficient_excuse_balance";
    }
  | { kind: "excuse_employee_required" };

export type ExcuseBalanceAdjustmentResult =
  | { detail: EmployeeExcuseBalance; kind: "ok" }
  | { kind: "not_found" }
  | { kind: "conflict" }
  | { availableMinutes: number; kind: "insufficient_balance" };

const excuseMonthPattern = /^\d{4}-(?:0[1-9]|1[0-2])$/u;

function isValidExcuseMonth(value: string): boolean {
  if (!excuseMonthPattern.test(value)) return false;
  const parsed = new Date(`${value}-01T00:00:00Z`);
  return (
    Number.isFinite(parsed.valueOf()) &&
    parsed.toISOString().slice(0, 7) === value &&
    Number(value.slice(0, 4)) >= 2000
  );
}

export const excuseMonthSchema = z
  .string()
  .trim()
  .refine(isValidExcuseMonth, "Must be a valid calendar month (YYYY-MM)");

export const excuseBalanceQuerySchema = z
  .strictObject({
    month: excuseMonthSchema.optional(),
  })
  .transform(({ month }) => ({ month: month ?? currentExcuseBalanceMonth() }));

export const excuseBalanceAdjustmentInputSchema = z
  .strictObject({
    minutesDelta: z.number().int().min(-1_440).max(1_440),
    month: excuseMonthSchema,
    note: z.string().trim().min(1).max(1_000),
    version: z.number().int().min(1),
  })
  .refine((value) => value.minutesDelta !== 0, {
    message: "Adjustment minutes must not be zero",
    path: ["minutesDelta"],
  })
  .refine((value) => value.minutesDelta % 30 === 0, {
    message: "Adjustment minutes must use 30-minute increments",
    path: ["minutesDelta"],
  });

export type ExcuseBalanceQuery = z.infer<typeof excuseBalanceQuerySchema>;
export type ExcuseBalanceAdjustmentInput = z.infer<
  typeof excuseBalanceAdjustmentInputSchema
>;

export function currentExcuseBalanceMonth(referenceDate = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    month: "2-digit",
    timeZone: "Asia/Riyadh",
    year: "numeric",
  }).formatToParts(referenceDate);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  if (!year || !month) {
    throw new Error("Could not resolve the Riyadh calendar month");
  }
  return `${year}-${month}`;
}

export function excuseBalanceMonthForDate(isoDate: string): string {
  const month = isoDate.slice(0, 7);
  if (!isValidExcuseMonth(month) || isoDate.length !== 10) {
    throw new RangeError(`Invalid ISO date: ${isoDate}`);
  }
  const parsed = Date.parse(`${isoDate}T00:00:00Z`);
  if (
    !Number.isFinite(parsed) ||
    new Date(parsed).toISOString().slice(0, 10) !== isoDate
  ) {
    throw new RangeError(`Invalid ISO date: ${isoDate}`);
  }
  return month;
}
