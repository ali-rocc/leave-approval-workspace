import { z } from "zod";

export const isoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/u)
  .refine((value) => {
    const time = Date.parse(value + "T00:00:00Z");
    return (
      Number.isFinite(time) &&
      new Date(time).toISOString().slice(0, 10) === value
    );
  }, "Enter a valid date");
export function addDays(day: string, count: number): string {
  return new Date(Date.parse(day + "T00:00:00Z") + count * 86400000)
    .toISOString()
    .slice(0, 10);
}
/** Always derive from the original date, including after a February 29 anniversary. */
export function anniversary(commencement: string, offset: number): string {
  const year = Number(commencement.slice(0, 4)) + offset;
  const month = Number(commencement.slice(5, 7));
  const day = Math.min(
    Number(commencement.slice(8, 10)),
    new Date(Date.UTC(year, month, 0)).getUTCDate(),
  );
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
export function riyadhToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
const contractFields = {
  contractStart: isoDay,
  contractYears: z.union([z.literal(1), z.literal(2)]),
  entitlement: z.number().int().min(1).max(60),
  openingRemaining: z.array(z.number().int().min(0).max(366)).min(1).max(2),
  note: z.string().trim().min(3).max(1000),
};
export const setupServiceLeaveSchema = z
  .strictObject({
    ...contractFields,
    commencement: isoDay,
    employeeType: z.enum(["existing", "new"]),
    probationEnd: isoDay.nullable(),
    probationAllowance: z.number().int().min(0).max(60),
    probationUsed: z.number().int().min(0).max(60).default(0),
    previewToken: z.string().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.openingRemaining.length !== v.contractYears)
      ctx.addIssue({
        code: "custom",
        message: "Enter an opening balance for each contract year",
      });
    const offset =
      Number(v.contractStart.slice(0, 4)) - Number(v.commencement.slice(0, 4));
    if (offset < 0 || anniversary(v.commencement, offset) !== v.contractStart)
      ctx.addIssue({
        code: "custom",
        message: "Contract start must be a commencement anniversary",
      });
    if (
      v.employeeType === "new" &&
      (!v.probationEnd || v.probationEnd <= v.commencement)
    )
      ctx.addIssue({
        code: "custom",
        message: "New employees need a probation end date after commencement",
      });
    if (v.employeeType === "new" && v.contractStart !== v.commencement)
      ctx.addIssue({
        code: "custom",
        message: "A new employee's first contract must start on commencement",
      });
    if (v.employeeType === "new" && v.probationUsed > v.probationAllowance)
      ctx.addIssue({
        code: "custom",
        message:
          "The probation allowance must cover days already approved during probation",
      });
    if (v.probationAllowance > v.entitlement)
      ctx.addIssue({
        code: "custom",
        message: "Probation allowance cannot exceed the yearly entitlement",
      });
  });
export type ServiceSetup = z.infer<typeof setupServiceLeaveSchema>;
export const serviceCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("preview"),
    setup: setupServiceLeaveSchema,
  }),
  z.strictObject({
    action: z.literal("activate"),
    setup: setupServiceLeaveSchema,
  }),
  z.strictObject({
    action: z.literal("renew"),
    version: z.number().int().positive(),
    years: z.union([z.literal(1), z.literal(2)]),
    entitlement: z.number().int().min(1).max(60),
    note: z.string().trim().min(3).max(1000),
  }),
  z.strictObject({
    action: z.literal("probation"),
    version: z.number().int().positive(),
    probationEnd: isoDay.nullable(),
    allowance: z.number().int().min(0).max(60),
    note: z.string().trim().min(3).max(1000),
  }),
  z.strictObject({
    action: z.literal("carryover"),
    version: z.number().int().positive(),
    periodId: z.string().uuid(),
    days: z.number().int().positive().max(366),
    note: z.string().trim().min(3).max(1000),
  }),
  z.strictObject({
    action: z.literal("adjust"),
    version: z.number().int().positive(),
    periodId: z.string().uuid(),
    days: z
      .number()
      .int()
      .min(-366)
      .max(366)
      .refine((v) => v !== 0),
    note: z.string().trim().min(3).max(1000),
  }),
]);
export interface ServicePeriod {
  id: string;
  contractId: string;
  start: string;
  end: string;
  entitlement: number;
  available: number;
  used: number;
  borrowed: number;
  adjustment: number;
  pending: number;
}
export interface ServiceProfile {
  commencement: string;
  employeeType: "existing" | "new";
  probationEnd: string | null;
  probationAllowance: number;
  version: number;
}
export interface ServiceAllocation {
  date: string;
  periodId: string;
  borrowed: boolean;
}
export function allocateServiceDays(input: {
  dates: readonly string[];
  periods: readonly ServicePeriod[];
  profile: ServiceProfile;
  probationUsed: number;
  historical?: boolean;
}): { allocations: ServiceAllocation[]; error: string | null } {
  const allocations: ServiceAllocation[] = [];
  const remaining = new Map(input.periods.map((p) => [p.id, p.available]));
  let probationUsed = input.probationUsed;
  for (const date of [...input.dates].sort()) {
    const period = input.periods.find((p) => p.start <= date && date < p.end);
    if (!period)
      return {
        allocations,
        error: `No confirmed contract covers ${date}. Ask HR to add the contract.`,
      };
    const probation =
      input.profile.probationEnd !== null &&
      date >= input.profile.commencement &&
      date < input.profile.probationEnd;
    if (
      probation &&
      ++probationUsed > input.profile.probationAllowance &&
      !input.historical
    )
      return {
        allocations,
        error: `The combined probation allowance is ${input.profile.probationAllowance} days. Ask HR to review it.`,
      };
    let funding = period;
    if ((remaining.get(funding.id) ?? 0) <= 0) {
      const next = input.periods.find(
        (p) => p.contractId === period.contractId && p.start === period.end,
      );
      // Probation cannot be financed by borrowing; only year one of this signed contract can borrow.
      if (!probation && next && (remaining.get(next.id) ?? 0) > 0)
        funding = next;
      else if (!input.historical)
        return {
          allocations,
          error: `Insufficient leave for ${period.start} to ${addDays(period.end, -1)}.`,
        };
    }
    remaining.set(funding.id, (remaining.get(funding.id) ?? 0) - 1);
    allocations.push({
      date,
      periodId: funding.id,
      borrowed: funding.id !== period.id,
    });
  }
  return { allocations, error: null };
}
