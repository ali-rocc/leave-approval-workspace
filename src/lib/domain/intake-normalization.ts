import { z } from "zod";

import type { RequestSubmission } from "@/lib/database/leave-request-repository";
import { excuseRequestSubmissionSchema } from "@/lib/domain/excuse-request";
import {
  FORM_FIELDS,
  type FormValues,
  type SubmissionIssue,
} from "@/lib/domain/intake";
import { leaveRequestSubmissionSchema } from "@/lib/domain/leave-request";

const compact = (value: string | undefined) =>
  (value ?? "").trim().replace(/\s+/gu, " ");
export function validApplicantEmail(value: string | undefined): string | null {
  const email = compact(value).toLowerCase();
  return z.email().max(254).safeParse(email).success ? email : null;
}

export function intakeRequestKind(
  value: string | undefined,
  sourceKind: string,
): "leave" | "excuse" | null {
  const kind = compact(value).toLowerCase();
  if (!kind && (sourceKind === "leave" || sourceKind === "excuse"))
    return sourceKind;
  if (/^leave(?:\s|$)/u.test(kind)) return "leave";
  if (/^excuse(?:\s|$)/u.test(kind)) return "excuse";
  return null;
}

export function intakeDepartment(values: FormValues): string | undefined {
  const explicit = compact(values.departmentCode).toLowerCase();
  const aliases: Record<string, string> = {
    doctor: "doctors",
    doctors: "doctors",
    lab: "laboratory",
    laboratory: "laboratory",
    nurse: "nursing",
    nursing: "nursing",
    radiology: "radiology",
    receptionist: "reception",
    reception: "reception",
    sterilization: "sterilization",
    accounting: "accounting",
    accountant: "accounting",
    inventory: "inventory",
    administration: "administration",
    administrator: "reception",
  };
  if (explicit) return aliases[explicit] ?? explicit;
  const title = compact(values.jobTitle).toLowerCase();
  const rules: Array<[RegExp, string]> = [
    [/dental lab|laboratory|lab technician/u, "laboratory"],
    [/dentist|doctor/u, "doctors"],
    [/dental assistant|nurs/u, "nursing"],
    [/radiology|x-?ray/u, "radiology"],
    [/sterili[sz]ation/u, "sterilization"],
    [/reception|administrator|call center/u, "reception"],
    [/administrat/u, "administration"],
    [/account/u, "accounting"],
    [/inventory/u, "inventory"],
  ];
  return rules.find(([pattern]) => pattern.test(title))?.[1];
}

export type IntakeDateOrder = "MDY" | "DMY";

export function dateValue(value: string, dateOrder: IntakeDateOrder): string {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/u.exec(value);
  const iso = match
    ? `${match[3]}-${match[dateOrder === "DMY" ? 2 : 1]!.padStart(2, "0")}-${match[dateOrder === "DMY" ? 1 : 2]!.padStart(2, "0")}`
    : value;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(iso))
    throw new Error(
      `Use ${dateOrder === "DMY" ? "D/M/YYYY" : "M/D/YYYY"} or YYYY-MM-DD.`,
    );
  const parsed = new Date(`${iso}T00:00:00Z`);
  if (
    Number.isNaN(parsed.valueOf()) ||
    parsed.toISOString().slice(0, 10) !== iso
  )
    throw new Error("Enter a valid calendar date.");
  return iso;
}

export function timeValue(value: string): string {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/iu.exec(value);
  if (!match) throw new Error("Use a time such as 2:00 PM or 14:00.");
  let hour = Number(match[1]);
  const minute = Number(match[2]);
  if (minute > 59 || Number(match[3] ?? 0) !== 0)
    throw new Error("Enter a valid time using whole minutes.");
  if (match[4]) {
    if (hour < 1 || hour > 12) throw new Error("Use hours 1–12 with AM or PM.");
    hour = (hour % 12) + (match[4].toLowerCase() === "pm" ? 12 : 0);
  } else if (hour > 23) throw new Error("Use hours 0–23 for a 24-hour time.");
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function timestampValue(value: string, dateOrder: IntakeDateOrder): string {
  const match =
    /^(\d{1,2}\/\d{1,2}\/\d{4})\s+(\d{1,2}:\d{2})(?::(\d{2}))?\s*(am|pm)?$/iu.exec(
      value,
    );
  if (match) {
    const date = dateValue(match[1]!, dateOrder);
    const time = timeValue(`${match[2]} ${match[4] ?? ""}`.trim());
    const seconds = Number(match[3] ?? 0);
    if (seconds > 59) throw new Error("Submission timestamp is invalid.");
    return new Date(
      `${date}T${time}:${String(seconds).padStart(2, "0")}+03:00`,
    ).toISOString();
  }
  if (!/(Z|[+-]\d{2}:\d{2})$/u.test(value) || Number.isNaN(Date.parse(value)))
    throw new Error(
      "Submission timestamp needs a valid date, time, and timezone.",
    );
  return new Date(value).toISOString();
}

function durationValue(value: string): number {
  const normalized = value
    .toLowerCase()
    .replace(/[–—-]/gu, " ")
    .replace(/&/gu, " and ")
    .replace(/\s+/gu, " ")
    .trim();
  const choices: Array<[number, string[]]> = [
    [
      30,
      [
        "30",
        "30 minute",
        "30 minutes",
        "30 min",
        "30 mins",
        "half hour",
        "half an hour",
        "0.5 hour",
        "0.5 hours",
      ],
    ],
    [
      60,
      [
        "60",
        "1 hour",
        "one hour",
        "60 minute",
        "60 minutes",
        "60 min",
        "60 mins",
      ],
    ],
    [
      90,
      [
        "90",
        "1 hour and 30 minutes",
        "1 hour 30 minutes",
        "one hour and 30 minutes",
        "one and a half hours",
        "1.5 hours",
        "90 minute",
        "90 minutes",
        "90 min",
      ],
    ],
    [
      120,
      [
        "120",
        "2 hour",
        "2 hours",
        "two hours",
        "120 minute",
        "120 minutes",
        "120 min",
      ],
    ],
  ];
  const duration = choices.find(([, aliases]) =>
    aliases.includes(normalized),
  )?.[0];
  if (!duration)
    throw new Error("Choose 30 minutes, 1 hour, 1.5 hours, or 2 hours.");
  return duration;
}

function documentValue(value: string): string {
  // Forms file uploads can contain several links in one cell. Preserve the
  // legacy first-valid-Drive-link behavior; retain the complete original cell.
  for (const candidate of value.match(/https?:\/\/[^\s,;"'<>]+/giu) ?? []) {
    const cleaned = candidate.replace(/[\])>},.]+$/gu, "");
    try {
      const url = new URL(cleaned);
      if (
        url.protocol === "https:" &&
        ["drive.google.com", "docs.google.com"].includes(url.hostname) &&
        !url.username &&
        !url.password &&
        !url.port
      )
        return cleaned;
    } catch {
      // A later link in the same upload cell may be valid.
    }
  }
  throw new Error("Document URL must be a valid HTTPS Google Drive link.");
}

export function normalizeIntakeSubmission(
  values: FormValues,
  input: {
    sourceKind: string;
    externalId: string;
    departmentCode?: string;
    dateOrder?: IntakeDateOrder;
  },
): {
  kind: "leave" | "excuse" | null;
  issues: SubmissionIssue[];
  payload: RequestSubmission | null;
} {
  const issues: SubmissionIssue[] = [];
  const field = (name: keyof FormValues) => compact(values[name]);
  const add = (
    name: string,
    message: string,
    category: SubmissionIssue["category"] = "applicant",
  ) => {
    if (!issues.some((issue) => issue.field === name))
      issues.push({ field: name, code: "INVALID_FIELD", message, category });
  };
  const parse = <T>(
    name: keyof FormValues,
    parser: (value: string) => T,
    fallback: T,
  ): T => {
    try {
      return parser(field(name));
    } catch (error) {
      add(
        name,
        error instanceof Error ? error.message : "Check this value.",
        name === "submittedAt" ? "configuration" : "applicant",
      );
      return fallback;
    }
  };
  const kind = intakeRequestKind(values.requestKind, input.sourceKind);
  if (!kind) add("requestKind", "Choose Leave or Excuse.");
  const email = validApplicantEmail(values.employeeEmail);
  if (!email) add("employeeEmail", "Enter a valid employee email address.");
  const supervisor = field("supervisorEmail");
  if (supervisor && !validApplicantEmail(supervisor))
    add("supervisorEmail", "Enter a valid direct supervisor email address.");
  // Match the source sheet's display order, including ambiguous dates like 1/12.
  // Existing sources keep MDY; never guess the order independently per cell.
  const dateOrder = input.dateOrder ?? "MDY";
  const parseDate = (value: string) => dateValue(value, dateOrder);
  const startDate = parse("startDate", parseDate, field("startDate"));
  const endDate =
    kind === "excuse"
      ? startDate
      : parse("endDate", parseDate, field("endDate"));
  const submittedAt = parse(
    "submittedAt",
    (value) => timestampValue(value, dateOrder),
    field("submittedAt"),
  );
  const startTime =
    kind === "excuse" || field("startTime")
      ? parse("startTime", timeValue, field("startTime"))
      : null;
  const endTime =
    kind === "excuse" || field("endTime")
      ? parse("endTime", timeValue, field("endTime"))
      : null;
  let leaveType = field("leaveType").toLowerCase().replace(/[–—]/gu, "-");
  const leaveTypes: Record<string, string> = {
    "full day": "full_day",
    "one-hour permission - start of shift": "one_hour_start_of_shift",
    "one hour permission - start of shift": "one_hour_start_of_shift",
    "one-hour permission - end of shift": "one_hour_end_of_shift",
    "one hour permission - end of shift": "one_hour_end_of_shift",
    "two-hour permission - start of shift": "two_hour_start_of_shift",
    "two hour permission - start of shift": "two_hour_start_of_shift",
    "two-hour permission - end of shift": "two_hour_end_of_shift",
    "two hour permission - end of shift": "two_hour_end_of_shift",
  };
  leaveType = leaveTypes[leaveType] ?? (leaveType || "full_day");
  const departmentCode = input.departmentCode ?? intakeDepartment(values);
  const payload: Record<string, unknown> = {
    externalRequestId: input.externalId,
    employeeName: field("employeeName"),
    employeeEmail: email ?? field("employeeEmail"),
    ...(supervisor ? { supervisorEmail: supervisor.toLowerCase() } : {}),
    ...(departmentCode ? { departmentCode } : {}),
    leaveType,
    leaveCategory: field("leaveCategory").replace(/\s+[\u0600-\u06ff].*$/u, ""),
    startDate,
    endDate,
    startTime,
    endTime,
    reason: field("reason"),
    notes: field("notes"),
    source: kind === "excuse" ? "google_forms_excuse" : "google_forms",
    submittedAt,
  };
  if (kind === "excuse") {
    const duration = parse("duration", durationValue, 0);
    payload.requestKind = "excuse";
    payload.leaveType = `excuse_${duration}_minutes`;
    payload.leaveCategory = "Excuse";
    const replacement = field("replacementAvailability").toLowerCase();
    if (
      ["yes", "y", "available"].includes(replacement) ||
      /^yes\s+[\u0600-\u06ff\s]+$/u.test(replacement)
    )
      payload.replacementAvailability = "yes";
    else if (
      ["no", "n", "not available"].includes(replacement) ||
      /^no\s+[\u0600-\u06ff\s]+$/u.test(replacement)
    )
      payload.replacementAvailability = "no";
    else if (/^other(?:\s*:|$)/iu.test(replacement)) {
      payload.replacementAvailability = "other";
      payload.replacementDetails =
        field("replacementDetails") ||
        field("replacementAvailability")
          .replace(/^other\s*:?/iu, "")
          .trim();
      if (!payload.replacementDetails)
        add(
          "replacementDetails",
          "Describe the replacement arrangement when choosing Other.",
        );
    } else
      add("replacementAvailability", "Choose Yes, No, or Other with details.");
    if (
      payload.replacementAvailability !== "other" &&
      field("replacementDetails")
    )
      add(
        "replacementDetails",
        "Replacement details are only used with Other.",
      );
    if (
      duration &&
      !issues.some((issue) => ["startTime", "endTime"].includes(issue.field))
    ) {
      const minutes = (time: string | null) =>
        Number(time?.slice(0, 2)) * 60 + Number(time?.slice(3, 5));
      const actual = minutes(endTime) - minutes(startTime);
      if (actual !== duration)
        add(
          "duration",
          actual < 0
            ? `Time back (${endTime}) is earlier than Time out (${startTime}). These times are in reverse order; switch them if you meant a ${duration}-minute excuse.`
            : `Selected ${duration} minutes, but Time Out to Time In is ${actual} minutes. Correct the hours or times.`,
        );
    }
  }
  if (field("documentUrl"))
    payload.documentUrl = parse(
      "documentUrl",
      documentValue,
      field("documentUrl"),
    );
  const parsed =
    kind === "excuse"
      ? excuseRequestSubmissionSchema.safeParse(payload)
      : leaveRequestSubmissionSchema.safeParse(payload);
  if (!parsed.success)
    for (const issue of parsed.error.issues) {
      const name = issue.path.join(".");
      const label = FORM_FIELDS[name as keyof typeof FORM_FIELDS] ?? name;
      add(name, `${label}: ${issue.message}`);
    }
  return {
    kind,
    issues,
    payload: parsed.success && issues.length === 0 ? parsed.data : null,
  };
}
