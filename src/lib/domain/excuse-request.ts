import { z } from "zod";

export const EXCUSE_LEAVE_TYPES = [
  "excuse_30_minutes",
  "excuse_60_minutes",
  "excuse_90_minutes",
  "excuse_120_minutes",
] as const;

export const REPLACEMENT_AVAILABILITIES = ["yes", "no", "other"] as const;

const isoDatePattern = /^\d{4}-\d{2}-\d{2}$/;
const localTimePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const codePattern = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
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

function isValidIsoDate(value: string): boolean {
  if (!isoDatePattern.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const parsed = new Date(Date.UTC(year ?? 0, (month ?? 0) - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === (month ?? 0) - 1 &&
    parsed.getUTCDate() === day
  );
}

function timeToMinutes(value: string): number {
  const [hours = 0, minutes = 0] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

export function excuseDurationForType(
  leaveType: (typeof EXCUSE_LEAVE_TYPES)[number],
): 30 | 60 | 90 | 120 {
  const durations = {
    excuse_30_minutes: 30,
    excuse_60_minutes: 60,
    excuse_90_minutes: 90,
    excuse_120_minutes: 120,
  } as const;
  return durations[leaveType];
}

export const excuseRequestSubmissionSchema = z
  .strictObject({
    externalRequestId: z.string().trim().min(1).max(200),
    requestKind: z.literal("excuse"),
    employeeName: z.string().trim().min(1).max(200),
    employeeEmail: z.email().trim().toLowerCase(),
    supervisorEmail: z
      .email()
      .trim()
      .toLowerCase()
      .max(254)
      .nullable()
      .optional(),
    departmentCode: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(codePattern)
      .optional(),
    leaveType: z.enum(EXCUSE_LEAVE_TYPES),
    leaveCategory: z.literal("Excuse"),
    startDate: z
      .string()
      .refine(isValidIsoDate, "Must be a valid ISO date (YYYY-MM-DD)"),
    endDate: z
      .string()
      .refine(isValidIsoDate, "Must be a valid ISO date (YYYY-MM-DD)"),
    startTime: z
      .string()
      .regex(localTimePattern, "Must be a valid 24-hour time (HH:MM)"),
    endTime: z
      .string()
      .regex(localTimePattern, "Must be a valid 24-hour time (HH:MM)"),
    reason: z.string().trim().min(1).max(2_000),
    notes: z.string().trim().max(4_000).default(""),
    documentUrl: googleDriveUrlSchema.nullable().optional(),
    replacementAvailability: z.enum(REPLACEMENT_AVAILABILITIES),
    replacementDetails: z.string().trim().min(1).max(500).optional(),
    source: z.literal("google_forms_excuse"),
    submittedAt: z
      .string()
      .refine(
        (value) =>
          /(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
          !Number.isNaN(Date.parse(value)),
        "Must be an ISO timestamp with an explicit UTC offset",
      )
      .transform((value) => new Date(value).toISOString()),
  })
  .superRefine((request, context) => {
    if (request.startDate !== request.endDate) {
      context.addIssue({
        code: "custom",
        message: "Excuse requests must use one date",
        path: ["endDate"],
      });
    }

    const actualDuration =
      timeToMinutes(request.endTime) - timeToMinutes(request.startTime);
    const expectedDuration = excuseDurationForType(request.leaveType);
    if (actualDuration !== expectedDuration) {
      context.addIssue({
        code: "custom",
        message:
          actualDuration < 0
            ? "Time back must be later than Time out"
            : `Excuse time must equal ${expectedDuration} minutes`,
        path: ["endTime"],
      });
    }

    if (
      request.replacementAvailability === "other" &&
      !request.replacementDetails
    ) {
      context.addIssue({
        code: "custom",
        message: "Replacement details are required when availability is Other",
        path: ["replacementDetails"],
      });
    }
    if (
      request.replacementAvailability !== "other" &&
      request.replacementDetails !== undefined
    ) {
      context.addIssue({
        code: "custom",
        message: "Replacement details are only allowed for Other",
        path: ["replacementDetails"],
      });
    }
  });

export type ExcuseRequestSubmission = z.infer<
  typeof excuseRequestSubmissionSchema
>;

export type ReplacementAvailability =
  (typeof REPLACEMENT_AVAILABILITIES)[number];
