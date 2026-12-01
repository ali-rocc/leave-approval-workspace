import {
  FORM_FIELDS,
  type FormField,
  type FormValues,
  type SubmissionDetail,
} from "@/lib/domain/intake";
import {
  dateValue,
  intakeRequestKind,
  timeValue,
} from "@/lib/domain/intake-normalization";

export function submissionDraft(
  detail: Pick<
    SubmissionDetail,
    "current_values" | "date_order" | "request_kind"
  >,
): FormValues {
  const fields = { ...detail.current_values };
  fields.requestKind =
    intakeRequestKind(fields.requestKind, detail.request_kind ?? "unified") ??
    fields.requestKind ??
    "";
  for (const field of ["startDate", "endDate"] as const) {
    try {
      fields[field] = fields[field]?.trim()
        ? dateValue(fields[field]!.trim(), detail.date_order)
        : "";
    } catch {
      fields[field] = "";
    }
  }
  for (const field of ["startTime", "endTime"] as const) {
    try {
      fields[field] = fields[field]?.trim()
        ? timeValue(fields[field]!.trim())
        : "";
    } catch {
      fields[field] = "";
    }
  }
  const replacement = fields.replacementAvailability?.trim().toLowerCase();
  if (replacement && ["yes", "no", "other"].includes(replacement))
    fields.replacementAvailability = replacement;
  return fields;
}

// Display formatting must never silently rewrite untouched submitted answers.
export function changedSubmissionFields(
  initial: FormValues,
  current: FormValues,
): FormValues {
  return Object.fromEntries(
    Object.entries(current).filter(
      ([field, value]) => (initial[field as FormField] ?? "") !== (value ?? ""),
    ),
  );
}

export function correctionNote(
  changes: FormValues,
  confirmed: boolean,
): string {
  const labels = Object.keys(changes).map(
    (field) => FORM_FIELDS[field as FormField],
  );
  return [
    labels.length
      ? `Corrected ${labels.join(", ")}.`
      : "Reviewed submitted details.",
    confirmed ? "Verified the applicant's email address." : "",
  ]
    .filter(Boolean)
    .join(" ");
}
