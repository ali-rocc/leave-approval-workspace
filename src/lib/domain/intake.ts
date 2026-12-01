import { z } from "zod";

export const SUBMISSION_STATES = [
  "received",
  "retry_pending",
  "needs_attention",
  "processed",
  "dismissed",
] as const;
export type SubmissionState = (typeof SUBMISSION_STATES)[number];
export type IssueCategory = "applicant" | "configuration" | "technical";
export interface SubmissionIssue {
  [key: string]: string;
  field: string;
  code: string;
  message: string;
  category: IssueCategory;
}

/** These are the only form values retained by the application. */
export const FORM_FIELDS = {
  requestKind: "Type of request",
  employeeName: "Employee name",
  employeeEmail: "Employee email",
  supervisorEmail: "Direct supervisor email",
  departmentCode: "Department",
  jobTitle: "Job title",
  leaveCategory: "Leave category",
  leaveType: "Leave type",
  startDate: "Start date",
  endDate: "End date",
  startTime: "Time out / start time",
  endTime: "Time in / end time",
  duration: "Excuse hours",
  replacementAvailability: "Replacement availability",
  replacementDetails: "Replacement details",
  reason: "Reason",
  notes: "Notes",
  documentUrl: "Supporting document",
  submittedAt: "Submitted at",
} as const;
export type FormField = keyof typeof FORM_FIELDS;
export type FormValues = Partial<Record<FormField, string>>;

export const FORM_FIELD_ALIASES: Record<FormField, string[]> = {
  requestKind: ["Type of Request"],
  employeeName: ["Employee Name", "Employee's Name", "Name"],
  employeeEmail: ["Employee Email", "Employee's Email", "Email Address"],
  supervisorEmail: [
    "Direct Supervisor Email",
    "Direct Supervisor",
    "Supervisor Email",
  ],
  departmentCode: ["Department", "Departments"],
  jobTitle: ["Job Title"],
  leaveCategory: ["Leave Category", "Leave Type"],
  leaveType: ["Request Type", "Status"],
  startDate: ["Leave Start Date", "Start Date", "Excuse Date", "Date"],
  endDate: ["Leave End Date", "End Date"],
  startTime: ["Time Out", "Out Time", "Start Time", "Start Excuse Time"],
  endTime: ["Time In", "Return Time", "End Time", "End Excuse Time"],
  duration: ["Excuse hours", "Excuse Duration", "Duration"],
  replacementAvailability: [
    "Availability of a replacement employee",
    "Replacement Employee Available",
    "Replacement Availability",
  ],
  replacementDetails: ["Replacement Details"],
  reason: [
    "Reason for Excuse Permission",
    "Excuse Reason",
    "Reason",
    "Reason to Leave",
  ],
  notes: ["Notes"],
  documentUrl: ["Document URL", "Upload your Documents"],
  submittedAt: ["Timestamp", "Submitted At"],
};

function documentFieldValue(value: unknown): string {
  const pending = Array.isArray(value) ? [...value] : [value];
  const links: string[] = [];
  while (pending.length) {
    const current = pending.shift();
    if (current === null || current === undefined) continue;
    if (Array.isArray(current)) {
      pending.push(...current);
      continue;
    }
    if (typeof current === "object") {
      for (const key of [
        "url",
        "href",
        "link",
        "value",
        "webViewLink",
        "files",
        "file",
        "items",
      ]) {
        if (key in current) pending.push(Reflect.get(current, key));
      }
      const id = Reflect.get(current, "id");
      if (typeof id === "string" && /^[a-zA-Z0-9_-]+$/u.test(id))
        links.push(
          `https://drive.google.com/open?id=${encodeURIComponent(id)}`,
        );
      continue;
    }
    const raw = String(current).trim();
    if (raw) links.push(raw);
  }
  return links.join(", ");
}

export function projectFormValues(row: Record<string, unknown>): FormValues {
  const values: FormValues = {};
  const entries = Object.entries(row);
  for (const field of Object.keys(FORM_FIELDS) as FormField[]) {
    // A nonblank value wins when a unified form includes separate leave/excuse columns.
    for (const alias of [field, ...FORM_FIELD_ALIASES[field]]) {
      const matches = entries.filter(([header]) => {
        const key = header.trim().toLowerCase().replace(/\s+/gu, " ");
        const expected = alias.toLowerCase();
        return (
          key === expected ||
          key.startsWith(`${expected} `) ||
          key.startsWith(`${expected}:`) ||
          key.includes(`(${expected})`)
        );
      });
      const entry =
        matches.find(
          ([, value]) => value !== null && String(value).trim() !== "",
        ) ?? matches[0];
      if (
        field === "documentUrl" &&
        entry?.[1] !== null &&
        entry?.[1] !== undefined
      ) {
        const document = documentFieldValue(entry[1]);
        if (document) {
          values[field] = document;
          break;
        }
      }
      if (entry && ["string", "number", "boolean"].includes(typeof entry[1])) {
        values[field] = String(entry[1]);
        if (values[field]?.trim()) break;
      }
    }
  }
  return values;
}

export const intakeEnvelopeSchema = z.strictObject({
  sourceId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
  // Trigger events have no physical row number. Their permitted original fields
  // (including the form timestamp) are fingerprinted at the receipt boundary.
  rowNumber: z.number().int().min(2).max(10_000_000).optional(),
  fields: z
    .record(
      z.string().max(300),
      z.union([z.string().max(32_000), z.number(), z.boolean(), z.null()]),
    )
    .refine((fields) => Object.keys(fields).length <= 100)
    .transform(projectFormValues),
});
export type IntakeEnvelope = z.infer<typeof intakeEnvelopeSchema>;

const editableFields = Object.fromEntries(
  Object.keys(FORM_FIELDS).map((key) => [
    key,
    z.string().max(32_000).optional(),
  ]),
);
export const submissionActionSchema = z
  .strictObject({
    action: z.enum(["correct_retry", "retry", "dismiss"]),
    version: z.number().int().min(1),
    note: z.string().trim().min(1).max(2_000),
    fields: z.strictObject(editableFields).optional(),
    confirmEmail: z.boolean().default(false),
  })
  .superRefine((value, context) => {
    if (
      value.action !== "correct_retry" &&
      (value.fields || value.confirmEmail)
    )
      context.addIssue({
        code: "custom",
        path: ["fields"],
        message: "Only a correction may change fields or confirm an email",
      });
  });
export type SubmissionAction = z.infer<typeof submissionActionSchema>;

export const submissionQuerySchema = z.object({
  state: z.enum([...SUBMISSION_STATES, "open", "all"]).default("open"),
  kind: z.enum(["leave", "excuse"]).optional(),
  category: z.enum(["applicant", "configuration", "technical"]).optional(),
  search: z.string().trim().max(200).default(""),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});
export type SubmissionQuery = z.infer<typeof submissionQuerySchema>;

export interface SubmissionRecord {
  id: string;
  source_id: string;
  source_name: string;
  row_number: number | null;
  original_values: FormValues;
  current_values: FormValues;
  state: SubmissionState;
  request_kind: "leave" | "excuse" | null;
  category: IssueCategory | null;
  issues: SubmissionIssue[];
  assigned_supervisor_id: string | null;
  employee_id: string | null;
  applicant_email: string | null;
  email_confirmed: boolean;
  request_id: string | null;
  attempts: number;
  version: number;
  next_attempt_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SubmissionEvent {
  id: string;
  action: string;
  actor_name: string;
  note: string | null;
  changes: Record<string, { before: string; after: string }>;
  issues: SubmissionIssue[];
  created_at: string;
}
export interface SubmissionNotificationStatus {
  event_type: string;
  recipient_email: string;
  status: string;
  attempts: number;
  sent_at: string | null;
}
export interface SubmissionDetail extends SubmissionRecord {
  date_order: "DMY" | "MDY";
  matched_employee: {
    name: string;
    email: string | null;
    departmentCode: string;
  } | null;
  events: SubmissionEvent[];
  notifications: SubmissionNotificationStatus[];
}
