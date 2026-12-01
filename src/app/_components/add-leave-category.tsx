"use client";

import { useState, type FormEvent } from "react";
import {
  createLeaveCategorySchema,
  MAX_LEAVE_CATEGORIES,
  type LeaveCategory,
} from "@/lib/domain/leave-category";

const emptyCategory = {
  name: "",
  color: "#0d9488",
  maxAwayPerDay: 2,
  maxDaysPerRequest: 30,
};

export function AddLeaveCategory({
  count,
  disabled,
  onCreated,
  onBusyChange,
}: {
  count: number;
  disabled: boolean;
  onCreated: (category: LeaveCategory) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(emptyCategory);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || disabled) return;
    setError("");
    const parsed = createLeaveCategorySchema.safeParse(draft);
    if (!parsed.success) {
      setError(
        parsed.error.issues[0]?.message ?? "Check the category details.",
      );
      return;
    }
    setBusy(true);
    onBusyChange(true);
    try {
      const response = await fetch("/api/v1/leave-categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      const payload = (await response.json()) as {
        data?: { category: LeaveCategory };
        error?: { message: string };
      };
      if (!response.ok || !payload.data)
        throw new Error(
          payload.error?.message ?? "The category could not be created.",
        );
      onCreated(payload.data.category);
      setNotice(
        `${payload.data.category.name} was created and is active. Add the same English name to the development Google Form's leave choices to use it for submissions.`,
      );
      setDraft(emptyCategory);
      setOpen(false);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "The category could not be created.",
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
          disabled={disabled || count >= MAX_LEAVE_CATEGORIES}
          onClick={() => {
            setOpen(true);
            setError("");
            setNotice("");
          }}
        >
          Add category
        </button>
      ) : (
        <form
          className="category-create-form"
          onSubmit={(event) => void create(event)}
          aria-labelledby="new-category-title"
        >
          <h4 id="new-category-title">Add a leave category</h4>
          <p>
            New categories follow the usual approval process. These limits show
            planning warnings; they do not create a leave allowance.
          </p>
          <fieldset disabled={busy || disabled}>
            <div className="category-create-fields">
              <label>
                Category name (English)
                <input
                  autoFocus
                  required
                  maxLength={100}
                  placeholder="Training Leave"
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
                People away per day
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
              <label>
                Days per request
                <input
                  type="number"
                  required
                  min={1}
                  max={366}
                  value={draft.maxDaysPerRequest}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      maxDaysPerRequest: Number(event.target.value),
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
                {busy ? "Creating…" : "Create category"}
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  setOpen(false);
                  setDraft(emptyCategory);
                  setError("");
                }}
              >
                Cancel new category
              </button>
            </div>
          </fieldset>
        </form>
      )}
      {count >= MAX_LEAVE_CATEGORIES && (
        <p>
          The catalog has reached its limit of {MAX_LEAVE_CATEGORIES}{" "}
          categories, including inactive ones.
        </p>
      )}
    </div>
  );
}
