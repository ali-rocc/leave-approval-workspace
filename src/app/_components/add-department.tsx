"use client";

import { useState, type FormEvent } from "react";
import {
  createDepartmentSchema,
  MAX_DEPARTMENTS,
  type CreatedDepartment,
} from "@/lib/domain/department";

const emptyDepartment = {
  name: "",
  color: "#475569",
  maxAwayPerDay: 2,
  warningAt: 1,
};

export function AddDepartment({
  count,
  disabled,
  onCreated,
  onBusyChange,
}: {
  count: number;
  disabled: boolean;
  onCreated: (department: CreatedDepartment) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(emptyDepartment);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || disabled) return;
    setError("");
    const parsed = createDepartmentSchema.safeParse(draft);
    if (!parsed.success) {
      setError(
        parsed.error.issues[0]?.message ?? "Check the department details.",
      );
      return;
    }
    setBusy(true);
    onBusyChange(true);
    try {
      const response = await fetch("/api/v1/departments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      const payload = (await response.json()) as {
        data?: { department: CreatedDepartment };
        error?: { message: string };
      };
      if (!response.ok || !payload.data)
        throw new Error(
          payload.error?.message ?? "The department could not be created.",
        );
      onCreated(payload.data.department);
      setNotice(
        `${payload.data.department.name} was created. In Workflow, assign its department supervisor. Then add its employees in Employees before submitting their requests.`,
      );
      setDraft(emptyDepartment);
      setOpen(false);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "The department could not be created.",
      );
    } finally {
      setBusy(false);
      onBusyChange(false);
    }
  }

  return (
    <div className="category-create">
      {notice && (
        <p className="category-create-notice" role="status">
          {notice}
        </p>
      )}
      {!open ? (
        <button
          type="button"
          className="secondary-button"
          disabled={disabled || count >= MAX_DEPARTMENTS}
          onClick={() => {
            setOpen(true);
            setError("");
            setNotice("");
          }}
        >
          Add department
        </button>
      ) : (
        <form
          className="category-create-form"
          onSubmit={(event) => void create(event)}
          aria-labelledby="new-department-title"
        >
          <h4 id="new-department-title">Add a department</h4>
          <p>
            Creating a department saves it immediately with an empty employee
            roster. Coverage limits show calendar warnings.
          </p>
          <fieldset disabled={busy || disabled}>
            <div className="category-create-fields">
              <label>
                Department name (English)
                <input
                  autoFocus
                  required
                  maxLength={100}
                  placeholder="Quality Assurance"
                  value={draft.name}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      name: event.target.value,
                    }))
                  }
                />
              </label>
              <label>
                Color
                <input
                  type="color"
                  value={draft.color}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      color: event.target.value,
                    }))
                  }
                />
              </label>
              <label>
                Warn when people away reaches
                <input
                  type="number"
                  required
                  min={1}
                  max={99}
                  value={draft.warningAt}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      warningAt: Number(event.target.value),
                    }))
                  }
                />
              </label>
              <label>
                Maximum people away per day
                <input
                  type="number"
                  required
                  min={1}
                  max={99}
                  value={draft.maxAwayPerDay}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      maxAwayPerDay: Number(event.target.value),
                    }))
                  }
                />
              </label>
            </div>
            {error && (
              <p role="alert" className="category-create-error">
                {error}
              </p>
            )}
            <div className="category-create-actions">
              <button type="submit" className="primary-button">
                {busy ? "Creating…" : "Create department"}
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  setOpen(false);
                  setDraft(emptyDepartment);
                  setError("");
                }}
              >
                Cancel new department
              </button>
            </div>
          </fieldset>
        </form>
      )}
      {count >= MAX_DEPARTMENTS && (
        <p>
          The directory has reached its limit of {MAX_DEPARTMENTS} departments,
          including inactive ones.
        </p>
      )}
    </div>
  );
}
