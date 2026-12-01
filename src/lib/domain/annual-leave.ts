import { z } from "zod";

import type { DoctorScheduleSetting } from "@/lib/domain/calendar";
import { projectDoctorShifts } from "@/lib/domain/doctor-schedule";

const dayMilliseconds = 86_400_000;
const fridayWeekday = 5;
const minimumLeaveYear = 2000;
const maximumLeaveYear = 9999;

export const ANNUAL_LEAVE_ENTITLEMENT_DAYS = 21;

export const ANNUAL_LEAVE_COUNTING_METHODS = [
  "clinic_workweek",
  "doctor_schedule",
] as const;

export const ANNUAL_LEAVE_LEDGER_ENTRY_TYPES = [
  "request_debit",
  "request_credit",
  "manual_adjustment",
] as const;

export type AnnualLeaveCountingMethod =
  (typeof ANNUAL_LEAVE_COUNTING_METHODS)[number];
export type AnnualLeaveLedgerEntryType =
  (typeof ANNUAL_LEAVE_LEDGER_ENTRY_TYPES)[number];

export interface AnnualLeaveImpact {
  periodLabel?: string;
  policyMessage?: string | null;
  adjustmentDays: number;
  availableAfterApproval: number;
  availableDays: number;
  chargeDays: number;
  entitlementDays: number;
  insufficient: boolean;
  pendingDays: number;
  usedDays: number;
  year: number;
}

export interface AnnualLeaveBalanceSummary {
  adjustmentDays: number;
  availableDays: number;
  departmentCode: string;
  departmentName: string;
  employeeEmail: string | null;
  employeeId: string;
  employeeName: string;
  entitlementDays: number;
  isActive: boolean;
  pendingDays: number;
  usedDays: number;
  version: number;
  year: number;
}

export interface AnnualLeaveLedgerEntry {
  actorEmail: string | null;
  actorName: string | null;
  actorUserId: string | null;
  approvalCycle: number | null;
  createdAt: string;
  daysDelta: number;
  employeeId: string;
  entryType: AnnualLeaveLedgerEntryType;
  id: string;
  leaveRequestId: string | null;
  note: string | null;
  reversalOfEntryId: string | null;
  year: number;
}

export interface AnnualLeaveEmployeeDetail {
  balance: AnnualLeaveBalanceSummary;
  ledger: AnnualLeaveLedgerEntry[];
}

export interface AnnualLeaveChargeDate {
  countingMethod: AnnualLeaveCountingMethod;
  date: string;
  year: number;
}

export interface AnnualLeaveYearCharge {
  chargeDays: number;
  dates: AnnualLeaveChargeDate[];
  year: number;
}

export interface AnnualLeaveCalculationInput {
  departmentCode: string;
  doctorSchedule?: DoctorScheduleSetting | null;
  endDate: string;
  startDate: string;
}

export type AnnualLeaveCalculationResult =
  | { chargeDates: AnnualLeaveChargeDate[]; kind: "ok" }
  | { kind: "doctor_schedule_required" };

const annualLeaveYearSchema = z.coerce
  .number()
  .int()
  .min(minimumLeaveYear)
  .max(maximumLeaveYear);

export const annualLeaveAdjustmentInputSchema = z
  .strictObject({
    daysDelta: z.number().int().min(-366).max(366),
    note: z.string().trim().min(1).max(1_000),
    version: z.number().int().min(1),
    year: annualLeaveYearSchema,
  })
  .refine((value) => value.daysDelta !== 0, {
    message: "Adjustment days must not be zero",
    path: ["daysDelta"],
  });

export const annualLeaveBalanceQuerySchema = z
  .strictObject({
    year: annualLeaveYearSchema.optional(),
  })
  .transform(({ year }) => ({ year: year ?? currentAnnualLeaveYear() }));

export type AnnualLeaveAdjustmentInput = z.infer<
  typeof annualLeaveAdjustmentInputSchema
>;
export type AnnualLeaveBalanceQuery = z.infer<
  typeof annualLeaveBalanceQuerySchema
>;

export function currentAnnualLeaveYear(referenceDate = new Date()): number {
  return Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Riyadh",
      year: "numeric",
    }).format(referenceDate),
  );
}

function parseIsoDate(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    throw new RangeError(`Invalid ISO date: ${value}`);
  }
  const parsed = Date.parse(`${value}T00:00:00Z`);
  if (
    !Number.isFinite(parsed) ||
    new Date(parsed).toISOString().slice(0, 10) !== value
  ) {
    throw new RangeError(`Invalid ISO date: ${value}`);
  }
  return parsed;
}

export function annualLeaveYear(isoDate: string): number {
  parseIsoDate(isoDate);
  return Number(isoDate.slice(0, 4));
}

function clinicWorkweekDates(
  startDate: string,
  endDate: string,
): AnnualLeaveChargeDate[] {
  const start = parseIsoDate(startDate);
  const end = parseIsoDate(endDate);
  if (end < start)
    throw new RangeError("endDate must be on or after startDate");

  const dates: AnnualLeaveChargeDate[] = [];
  for (let cursor = start; cursor <= end; cursor += dayMilliseconds) {
    const date = new Date(cursor);
    if (date.getUTCDay() === fridayWeekday) continue;
    const isoDate = date.toISOString().slice(0, 10);
    dates.push({
      countingMethod: "clinic_workweek",
      date: isoDate,
      year: date.getUTCFullYear(),
    });
  }
  return dates;
}

/**
 * Calculates the dates that consume annual leave under the fixed clinic
 * policy. General employees work Saturday through Thursday. Doctors consume
 * leave only on persisted weekly or alternating schedule dates. The result is
 * a snapshot candidate; repositories persist it before recording a debit so
 * later schedule changes cannot rewrite prior balances.
 */
export function calculateAnnualLeaveChargeDates(
  input: AnnualLeaveCalculationInput,
): AnnualLeaveCalculationResult {
  const start = parseIsoDate(input.startDate);
  const end = parseIsoDate(input.endDate);
  if (end < start)
    throw new RangeError("endDate must be on or after startDate");

  if (input.departmentCode !== "doctors") {
    return {
      chargeDates: clinicWorkweekDates(input.startDate, input.endDate),
      kind: "ok",
    };
  }

  const doctor = input.doctorSchedule;
  if (!doctor || doctor.entries.length === 0) {
    return { kind: "doctor_schedule_required" };
  }

  const uniqueDates = new Set(
    projectDoctorShifts(input.startDate, input.endDate, doctor).map(
      ({ date }) => date,
    ),
  );
  const chargeDates = [...uniqueDates].sort().map((date) => ({
    countingMethod: "doctor_schedule" as const,
    date,
    year: annualLeaveYear(date),
  }));
  return { chargeDates, kind: "ok" };
}

export function groupAnnualLeaveChargeDatesByYear(
  chargeDates: readonly AnnualLeaveChargeDate[],
): AnnualLeaveYearCharge[] {
  const byYear = new Map<number, AnnualLeaveChargeDate[]>();
  for (const chargeDate of chargeDates) {
    const values = byYear.get(chargeDate.year) ?? [];
    values.push(chargeDate);
    byYear.set(chargeDate.year, values);
  }
  return [...byYear.entries()]
    .sort(([left], [right]) => left - right)
    .map(([year, dates]) => ({
      chargeDays: dates.length,
      dates: [...dates].sort((left, right) =>
        left.date.localeCompare(right.date),
      ),
      year,
    }));
}
