import { z } from "zod";

export const REQUEST_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "cancelled",
] as const;
export const SUBMISSION_SOURCES = ["google_forms"] as const;
export const APPROVAL_MODES = [
  "manager_one_step",
  "supervisor_then_director",
] as const;

const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;
const localTimePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const codePattern = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
const minimumSupportedLeaveYear = 2000;
const maximumRequestCalendarDays = 366;
const dayMilliseconds = 86_400_000;

function isValidIsoDate(value: string): boolean {
  if (!isoDatePattern.test(value)) {
    return false;
  }

  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year ?? 0, (month ?? 0) - 1, day));

  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === (month ?? 0) - 1 &&
    parsed.getUTCDate() === day
  );
}

const isoDateSchema = z
  .string()
  .refine(isValidIsoDate, "Must be a valid ISO date (YYYY-MM-DD)");
const localTimeSchema = z
  .string()
  .regex(localTimePattern, "Must be a valid 24-hour time (HH:MM)");
const codeSchema = z.string().trim().min(1).max(64).regex(codePattern);
const submittedAtSchema = z
  .string()
  .refine(
    (value) =>
      /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && !Number.isNaN(Date.parse(value)),
    "Must be an ISO timestamp with an explicit UTC offset",
  )
  .transform((value) => new Date(value).toISOString());

const googleDriveUrlSchema = z
  .url()
  .max(2_048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        (url.hostname === "drive.google.com" ||
          url.hostname === "docs.google.com")
      );
    } catch {
      return false;
    }
  }, "Document URL must be an HTTPS Google Drive link");

export const leaveRequestSubmissionSchema = z
  .strictObject({
    externalRequestId: z.string().trim().min(1).max(200),
    employeeName: z.string().trim().min(1).max(200),
    employeeEmail: z.email().trim().toLowerCase(),
    supervisorEmail: z
      .email()
      .trim()
      .toLowerCase()
      .max(254)
      .nullable()
      .optional(),
    departmentCode: codeSchema,
    leaveType: codeSchema,
    leaveCategory: z.string().trim().min(1).max(100).optional(),
    startDate: isoDateSchema,
    endDate: isoDateSchema,
    startTime: localTimeSchema.nullable(),
    endTime: localTimeSchema.nullable(),
    reason: z.string().trim().min(1).max(2_000),
    notes: z.string().trim().max(4_000).default(""),
    documentUrl: googleDriveUrlSchema.nullable().optional(),
    source: z.enum(SUBMISSION_SOURCES),
    submittedAt: submittedAtSchema,
  })
  .superRefine((request, context) => {
    const startYear = Number(request.startDate.slice(0, 4));
    const endYear = Number(request.endDate.slice(0, 4));
    if (startYear < minimumSupportedLeaveYear) {
      context.addIssue({
        code: "custom",
        message: `startDate year must be ${minimumSupportedLeaveYear} or later`,
        path: ["startDate"],
      });
    }
    if (endYear < minimumSupportedLeaveYear) {
      context.addIssue({
        code: "custom",
        message: `endDate year must be ${minimumSupportedLeaveYear} or later`,
        path: ["endDate"],
      });
    }

    if (request.endDate < request.startDate) {
      context.addIssue({
        code: "custom",
        message: "endDate must be on or after startDate",
        path: ["endDate"],
      });
    } else {
      const inclusiveCalendarDays =
        (Date.parse(`${request.endDate}T00:00:00Z`) -
          Date.parse(`${request.startDate}T00:00:00Z`)) /
          dayMilliseconds +
        1;
      if (inclusiveCalendarDays > maximumRequestCalendarDays) {
        context.addIssue({
          code: "custom",
          message: `A request cannot span more than ${maximumRequestCalendarDays} calendar days`,
          path: ["endDate"],
        });
      }
    }

    if ((request.startTime === null) !== (request.endTime === null)) {
      context.addIssue({
        code: "custom",
        message: "startTime and endTime must both be provided or both be null",
        path: [request.startTime === null ? "startTime" : "endTime"],
      });
    }

    if (request.startTime !== null && request.startDate !== request.endDate) {
      context.addIssue({
        code: "custom",
        message: "Timed permissions must start and end on the same date",
        path: ["endDate"],
      });
    }

    if (
      request.startTime !== null &&
      request.endTime !== null &&
      request.endTime <= request.startTime
    ) {
      context.addIssue({
        code: "custom",
        message: "endTime must be after startTime",
        path: ["endTime"],
      });
    }
  });

export type LeaveRequestSubmission = z.infer<
  typeof leaveRequestSubmissionSchema
>;
export type ApprovalMode = (typeof APPROVAL_MODES)[number];

export interface LeaveTypeTimingRule {
  durationMinutes: number | null;
  timingMode: "full_day" | "timed";
}

export interface TimingValidationIssue {
  field: "endTime" | "startTime";
  message: string;
}

function timeToMinutes(value: string): number {
  const [hours = 0, minutes = 0] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

export function validateLeaveTiming(
  request: Pick<LeaveRequestSubmission, "endTime" | "startTime">,
  rule: LeaveTypeTimingRule,
): TimingValidationIssue[] {
  if (rule.timingMode === "full_day") {
    return request.startTime === null && request.endTime === null
      ? []
      : [
          {
            field: "startTime",
            message: "Full-day leave must not include times",
          },
        ];
  }

  if (request.startTime === null || request.endTime === null) {
    return [
      {
        field: "startTime",
        message: "Permission leave must include start and end times",
      },
    ];
  }

  if (rule.durationMinutes === null) {
    return [];
  }

  const actualDuration =
    timeToMinutes(request.endTime) - timeToMinutes(request.startTime);

  return actualDuration === rule.durationMinutes
    ? []
    : [
        {
          field: "endTime",
          message: `Permission duration must equal ${rule.durationMinutes} minutes`,
        },
      ];
}
