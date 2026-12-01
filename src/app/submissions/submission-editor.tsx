"use client";

import { useEffect, useMemo, useState } from "react";
import {
  FORM_FIELDS,
  type FormField,
  type SubmissionAction,
  type SubmissionDetail,
} from "@/lib/domain/intake";
import {
  changedSubmissionFields,
  correctionNote,
  submissionDraft,
} from "./editor-values";

export interface EditorOption {
  code: string;
  name: string;
}
export type EditorAction = Pick<
  SubmissionAction,
  "action" | "fields" | "note" | "confirmEmail"
>;
const options: Partial<Record<FormField, Array<[string, string]>>> = {
  requestKind: [
    ["leave", "Leave"],
    ["excuse", "Excuse"],
  ],
  duration: [
    ["30 minutes", "30 minutes"],
    ["1 hour", "1 hour"],
    ["1.5 hours", "1 hour 30 minutes"],
    ["2 hours", "2 hours"],
  ],
  replacementAvailability: [
    ["yes", "Yes"],
    ["no", "No"],
    ["other", "Other / explain"],
  ],
  leaveType: [
    ["full_day", "Full day"],
    ["one_hour_start_of_shift", "1 hour at the start of shift"],
    ["one_hour_end_of_shift", "1 hour at the end of shift"],
    ["two_hour_start_of_shift", "2 hours at the start of shift"],
    ["two_hour_end_of_shift", "2 hours at the end of shift"],
  ],
};

export function SubmissionEditor({
  detail,
  departments,
  categories,
  busy,
  onAction,
  onDirtyChange,
}: {
  detail: SubmissionDetail;
  departments: EditorOption[];
  categories: EditorOption[];
  busy: boolean;
  onAction: (action: EditorAction) => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const initial = useMemo(() => submissionDraft(detail), [detail]);
  const [fields, setFields] = useState(initial);
  const [note, setNote] = useState("");
  const [confirmEmail, setConfirmEmail] = useState(false);
  const [actionError, setActionError] = useState("");
  const changes = changedSubmissionFields(initial, fields);
  const dirty =
    Object.keys(changes).length > 0 || confirmEmail || Boolean(note.trim());
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);
  const excuse = fields.requestKind === "excuse";
  const hasIssue = (field: FormField) =>
    detail.issues.some((issue) => issue.field === field);
  const set = (field: FormField, value: string) => {
    setFields((current) => ({ ...current, [field]: value }));
    if (["employeeEmail", "employeeName", "departmentCode"].includes(field))
      setConfirmEmail(false);
  };
  const labels: Partial<Record<FormField, string>> = {
    employeeName: "Employee name",
    employeeEmail: "Employee email",
    departmentCode: "Department",
    requestKind: "Request type",
    leaveType: "Leave duration",
    startDate: excuse ? "Excuse date" : "First day of leave",
    endDate: "Last day of leave",
    startTime: excuse ? "Time out" : "Start time",
    endTime: excuse ? "Time back" : "End time",
    duration: "Time away",
    reason: "Reason for the request",
    supervisorEmail: "Supervisor email (optional)",
    replacementDetails: "Replacement details",
    documentUrl: "Supporting document link (optional)",
  };
  const fieldControl = (field: FormField) => {
    const id = `submission-field-${field}`;
    const issues = detail.issues.filter((issue) => issue.field === field);
    const edited = Object.hasOwn(changes, field);
    const value = fields[field] ?? "";
    const isDate = field === "startDate" || field === "endDate";
    const isTime = field === "startTime" || field === "endTime";
    const original = detail.current_values[field];
    const choices =
      field === "departmentCode"
        ? departments.map((d) => [d.code, d.name])
        : field === "leaveCategory"
          ? categories.map((c) => [c.name, c.name])
          : options[field];
    const props = {
      id,
      name: field,
      value,
      disabled: busy,
      "aria-invalid": issues.length > 0 && !edited,
      "aria-describedby": `${id}-help`,
      onChange: (
        event: React.ChangeEvent<
          HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
        >,
      ) => set(field, event.target.value),
    };
    return (
      <div
        key={field}
        className={`submission-edit-field ${["reason", "notes", "replacementDetails", "documentUrl"].includes(field) ? "wide" : ""}`}
      >
        <label htmlFor={id}>
          {labels[field] ?? FORM_FIELDS[field]}
          {issues.length && !edited ? (
            <span className="submission-field-marker">Check this</span>
          ) : null}
        </label>
        {choices ? (
          <select {...props}>
            <option value="">
              {field === "departmentCode"
                ? "Use matched employee / job title"
                : field === "leaveType"
                  ? "Full day (default)"
                  : "Choose an option"}
            </option>
            {value && !choices.some(([code]) => code === value) ? (
              <option value={value}>Submitted: {value}</option>
            ) : null}
            {choices.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
        ) : ["reason", "notes", "replacementDetails"].includes(field) ? (
          <textarea {...props} rows={3} />
        ) : (
          <input
            {...props}
            type={
              isDate
                ? "date"
                : isTime
                  ? "time"
                  : field.toLowerCase().includes("email")
                    ? "email"
                    : field === "documentUrl"
                      ? "url"
                      : "text"
            }
            step={isTime ? 60 : undefined}
            autoComplete="off"
          />
        )}
        <div id={`${id}-help`} className="submission-field-help">
          {issues.length ? (
            edited ? (
              <span className="submission-field-updated">
                Updated. We’ll check this when you save.
              </span>
            ) : (
              issues.map((issue, index) => (
                <span className="submission-field-error" key={index}>
                  {issue.message}
                </span>
              ))
            )
          ) : null}
          {(isDate || isTime) && original && !initial[field] ? (
            <span>
              Submitted value: “{original}”. Choose a valid{" "}
              {isDate ? "date" : "time"} above.
            </span>
          ) : null}
          {field === "departmentCode" && detail.matched_employee ? (
            <span>
              Matched employee department:{" "}
              {departments.find(
                (d) => d.code === detail.matched_employee!.departmentCode,
              )?.name ?? detail.matched_employee.departmentCode}
              .
            </span>
          ) : null}
          {field === "employeeEmail" &&
          detail.matched_employee?.email &&
          value !== detail.matched_employee.email ? (
            <button
              type="button"
              className="submission-use-roster"
              disabled={busy}
              onClick={() =>
                set("employeeEmail", detail.matched_employee!.email!)
              }
            >
              Use roster email: {detail.matched_employee.email}
            </button>
          ) : null}
        </div>
      </div>
    );
  };
  const advanced: FormField[] = [
    "supervisorEmail",
    "documentUrl",
    "notes",
    "jobTitle",
    "submittedAt",
  ];
  const showTimes =
    excuse ||
    Boolean(fields.leaveType && fields.leaveType !== "full_day") ||
    Boolean(fields.startTime || fields.endTime) ||
    hasIssue("startTime") ||
    hasIssue("endTime");
  return (
    <form
      className="submission-editor"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void onAction({
          action: "correct_retry",
          fields: changes,
          confirmEmail,
          note: note.trim() || correctionNote(changes, confirmEmail),
        });
      }}
    >
      <div className="submission-editor-intro">
        <h3>Review and correct</h3>
        <p>
          Fix the highlighted details, then save. The original form answers stay
          in the history.
        </p>
      </div>
      <fieldset disabled={busy}>
        <legend>1. Employee</legend>
        <div className="submission-field-grid">
          {["employeeName", "employeeEmail", "departmentCode"].map((f) =>
            fieldControl(f as FormField),
          )}
        </div>
        {hasIssue("employeeEmail") ||
        confirmEmail ||
        Boolean(changes.employeeEmail) ? (
          <label className="submission-checkbox">
            <input
              type="checkbox"
              checked={confirmEmail}
              onChange={(event) => setConfirmEmail(event.target.checked)}
            />
            <span>
              I checked this email with the employee. Use it even if it differs
              from their roster address.
            </span>
          </label>
        ) : null}
      </fieldset>
      <fieldset disabled={busy}>
        <legend>2. {excuse ? "Excuse details" : "Leave details"}</legend>
        <div className="submission-field-grid">
          {fieldControl("requestKind")}
          {excuse ? (
            fieldControl("duration")
          ) : (
            <>
              {fieldControl("leaveCategory")}
              {fieldControl("leaveType")}
            </>
          )}
          {fieldControl("startDate")}
          {!excuse ? fieldControl("endDate") : null}
          {showTimes ? (
            <>
              {fieldControl("startTime")}
              {fieldControl("endTime")}
            </>
          ) : null}
          {excuse ? (
            <>
              {fieldControl("replacementAvailability")}
              {fields.replacementAvailability === "other" ||
              hasIssue("replacementDetails") ||
              fields.replacementDetails
                ? fieldControl("replacementDetails")
                : null}
            </>
          ) : null}
          {fieldControl("reason")}
        </div>
      </fieldset>
      <details
        className="submission-advanced"
        open={advanced.some(hasIssue) ? true : undefined}
      >
        <summary>
          More details{" "}
          {advanced.some(hasIssue) ? "— needs attention" : "(optional)"}
        </summary>
        <div className="submission-field-grid">
          {advanced.map(fieldControl)}
        </div>
      </details>
      <label className="submission-note">
        Note for the history <span>(optional when saving)</span>
        <textarea
          value={note}
          disabled={busy}
          onChange={(event) => {
            setNote(event.target.value);
            setActionError("");
          }}
          rows={2}
          maxLength={2000}
          placeholder="For example: confirmed the email with the employee by phone."
        />
      </label>
      <div className="submission-save-bar">
        <div>
          <strong>
            {Object.keys(changes).length
              ? `${Object.keys(changes).length} field${Object.keys(changes).length === 1 ? "" : "s"} changed`
              : "Ready to review"}
          </strong>
          <span>Valid requests continue to approvals after saving.</span>
        </div>
        <button
          type="submit"
          className="submission-primary"
          disabled={busy || (!Object.keys(changes).length && !confirmEmail)}
        >
          {busy ? "Saving…" : "Save and check again"}
        </button>
        <button
          type="button"
          className="submission-secondary"
          disabled={busy || !dirty}
          onClick={() => {
            setFields(initial);
            setConfirmEmail(false);
            setNote("");
            setActionError("");
          }}
        >
          Reset changes
        </button>
      </div>
      <details className="submission-other-actions">
        <summary>Retry or dismiss this submission</summary>
        <p>
          Retry checks the saved answers without using unsaved edits. Dismiss
          closes the issue and keeps its history.
        </p>
        {actionError ? (
          <p role="alert" className="submission-field-error">
            {actionError}
          </p>
        ) : null}
        <div className="submission-actions">
          <button
            type="button"
            className="submission-secondary"
            disabled={busy || Object.keys(changes).length > 0 || confirmEmail}
            onClick={() =>
              void onAction({
                action: "retry",
                note:
                  note.trim() || "Retried the saved submission after review.",
                confirmEmail: false,
              })
            }
          >
            Retry saved answers
          </button>
          <button
            type="button"
            className="submission-dismiss"
            disabled={busy}
            onClick={() => {
              if (!note.trim()) {
                setActionError(
                  "Add a note above explaining why this submission should be dismissed.",
                );
                return;
              }
              void onAction({
                action: "dismiss",
                note: note.trim(),
                confirmEmail: false,
              });
            }}
          >
            Dismiss submission
          </button>
        </div>
      </details>
    </form>
  );
}
