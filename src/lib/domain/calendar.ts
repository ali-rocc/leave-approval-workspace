import { z } from "zod";
import { MAX_DEPARTMENTS } from "@/lib/domain/department";

import type { DecisionState } from "@/lib/domain/approval";
import {
  isProtectedLeaveCategory,
  MAX_LEAVE_CATEGORIES,
} from "@/lib/domain/leave-category";

const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;
const colorPattern = /^#[a-fA-F0-9]{6}$/;

function validIsoDate(value: string): boolean {
  if (!isoDatePattern.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year ?? 0, (month ?? 0) - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === (month ?? 0) - 1 &&
    parsed.getUTCDate() === day
  );
}

const isoDateSchema = z.string().refine(validIsoDate, "Invalid ISO date");

const doctorScheduleEntrySchema = z.strictObject({
  clinics: z.string().trim().min(1).max(80),
  recurrence: z.union([z.literal("weekly"), z.literal("alternating")]),
  timeLabel: z.string().trim().min(1).max(40).nullable(),
  weekday: z.number().int().min(0).max(6),
});

const doctorScheduleSchema = z
  .strictObject({
    alternatingWeekAnchor: isoDateSchema.nullable(),
    code: z.string().regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/),
    displayName: z.string().trim().min(1).max(120),
    entries: z.array(doctorScheduleEntrySchema).max(7),
    sourceNote: z.string().trim().max(500),
    specialty: z.string().trim().min(1).max(160),
  })
  .superRefine((doctor, context) => {
    const weekdays = new Set<number>();
    doctor.entries.forEach((entry, index) => {
      if (weekdays.has(entry.weekday)) {
        context.addIssue({
          code: "custom",
          path: ["entries", index, "weekday"],
          message: "Each weekday can only have one schedule entry",
        });
      }
      weekdays.add(entry.weekday);
    });

    if (
      doctor.entries.some((entry) => entry.recurrence === "alternating") &&
      doctor.alternatingWeekAnchor === null
    ) {
      context.addIssue({
        code: "custom",
        path: ["alternatingWeekAnchor"],
        message: "Choose a date in an attendance week",
      });
    }
  });

export const calendarRangeSchema = z
  .object({
    start: isoDateSchema,
    end: isoDateSchema,
  })
  .superRefine((range, context) => {
    if (range.end < range.start) {
      context.addIssue({
        code: "custom",
        path: ["end"],
        message: "End must be on or after start",
      });
      return;
    }

    const span =
      (Date.parse(`${range.end}T00:00:00Z`) -
        Date.parse(`${range.start}T00:00:00Z`)) /
      86_400_000;
    if (span > 93) {
      context.addIssue({
        code: "custom",
        path: ["end"],
        message: "Calendar ranges cannot exceed 94 days",
      });
    }
  });

const categorySettingSchema = z.strictObject({
  code: z
    .string()
    .max(64)
    .regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/),
  name: z.string().trim().min(1).max(100),
  color: z.string().regex(colorPattern),
  maxAwayPerDay: z.number().int().min(1).max(99),
  maxDaysPerRequest: z.number().int().min(1).max(366),
  isActive: z.boolean(),
});

const departmentLimitSchema = z
  .strictObject({
    departmentCode: z.string().regex(/^[a-z0-9]+(?:_[a-z0-9]+)*$/),
    color: z.string().regex(colorPattern),
    staffCount: z.number().int().min(0).max(999),
    maxAwayPerDay: z.number().int().min(1).max(99),
    warningAt: z.number().int().min(1).max(99),
  })
  .refine((limit) => limit.warningAt <= limit.maxAwayPerDay, {
    path: ["warningAt"],
    message: "Warning level cannot exceed the daily limit",
  });

export const calendarSettingsUpdateSchema = z.strictObject({
  general: z.strictObject({
    clinicName: z.string().trim().min(1).max(120),
    weekStartsOn: z.union([z.literal(0), z.literal(1), z.literal(6)]),
    highlightFriday: z.boolean(),
    countPendingTowardLimits: z.boolean(),
    compactEvents: z.boolean(),
  }),
  categories: z
    .array(categorySettingSchema)
    .min(1)
    .max(MAX_LEAVE_CATEGORIES)
    .superRefine((categories, context) => {
      const codes = new Set<string>();
      const names = new Set<string>();
      categories.forEach((category, index) => {
        if (codes.has(category.code))
          context.addIssue({
            code: "custom",
            path: [index, "code"],
            message: "A category may only appear once.",
          });
        if (names.has(category.name.toLowerCase()))
          context.addIssue({
            code: "custom",
            path: [index, "name"],
            message: "Category names must be unique.",
          });
        if (isProtectedLeaveCategory(category.code) && !category.isActive)
          context.addIssue({
            code: "custom",
            path: [index, "isActive"],
            message: "Annual Leave and Excuse must stay active.",
          });
        codes.add(category.code);
        names.add(category.name.toLowerCase());
      });
    }),
  departmentLimits: z.array(departmentLimitSchema).min(1).max(MAX_DEPARTMENTS),
  doctorSchedules: z.array(doctorScheduleSchema).max(200),
});

export type CalendarSettingsUpdate = z.infer<
  typeof calendarSettingsUpdateSchema
>;

export type DoctorScheduleSetting =
  CalendarSettingsUpdate["doctorSchedules"][number];
export type DoctorScheduleEntry = DoctorScheduleSetting["entries"][number];

export interface ScheduledDoctorShift {
  clinics: string;
  date: string;
  recurrence: DoctorScheduleEntry["recurrence"];
  timeLabel: string | null;
}

export interface CalendarEvent {
  annualLeaveDates: string[];
  categoryCode: string;
  categoryColor: string;
  categoryName: string;
  departmentCode: string;
  departmentColor: string;
  departmentName: string;
  decisionState: DecisionState;
  durationMinutes: number | null;
  employeeName: string;
  endDate: string;
  endTime: string | null;
  id: string;
  leaveType: string;
  requestKind: "leave" | "excuse";
  scheduleDoctorCode: string | null;
  scheduleDoctorName: string | null;
  scheduleSourceNote: string | null;
  scheduleSpecialty: string | null;
  scheduleStatus:
    "linked" | "not_applicable" | "schedule_missing" | "unmatched";
  scheduledShifts: ScheduledDoctorShift[];
  startDate: string;
  startTime: string | null;
  status: string;
  submittedAt: string;
}

export interface CalendarSettings extends CalendarSettingsUpdate {
  departments: Array<{ code: string; name: string }>;
  updatedAt: string;
}
