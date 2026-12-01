"use client";

import { useState } from "react";
import type {
  AuthenticatedUser,
  RequestSummary,
} from "@/lib/domain/approval-ui";
import {
  canBatchApprove,
  canSelectRequest,
  collectMatchingRequests,
  runRequestBatch,
  type BatchAction,
  type BatchResult,
} from "./request-batch";

const labels = {
  approve: "Approve selected",
  review_later: "Move to Review later",
  restore_review: "Restore to main queue",
};

export function RequestBatchTools({
  items,
  selected,
  query,
  user,
  later,
  busy,
  onBusy,
  onConfirming,
  onSelect,
  onComplete,
}: {
  items: RequestSummary[];
  selected: RequestSummary[];
  query: string;
  user: AuthenticatedUser;
  later: boolean;
  busy: boolean;
  onBusy: (value: boolean) => void;
  onConfirming: (value: boolean) => void;
  onSelect: (items: RequestSummary[]) => void;
  onComplete: () => Promise<void>;
}) {
  const [action, setAction] = useState<BatchAction | null>(null);
  const [note, setNote] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState<BatchResult[]>([]);
  const [error, setError] = useState("");
  const selectable = items.filter((request) =>
    canSelectRequest(request, user.role, later),
  );
  const approvable = selected.filter(canBatchApprove);

  async function selectAll() {
    onBusy(true);
    setError("");
    try {
      onSelect(await collectMatchingRequests(query, user.role, later));
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "Could not select requests.",
      );
    } finally {
      onBusy(false);
    }
  }
  function choose(value: BatchAction) {
    setAction(value);
    onConfirming(true);
    setConfirmed(false);
    setNote("");
    setResults([]);
    setError("");
  }
  async function submit() {
    if (!action || busy || !selected.length || !confirmed) return;
    const snapshot = [...selected];
    onBusy(true);
    setError("");
    setProgress(0);
    try {
      const outcome = await runRequestBatch(
        snapshot,
        action,
        note.trim(),
        {
          ...(user.role === "manager"
            ? { coverageConfirmed: true as const }
            : {}),
          ...(user.role === "hr_manager"
            ? { balanceVerified: true as const }
            : {}),
        },
        setProgress,
      );
      setResults(outcome);
      setAction(null);
      onConfirming(false);
      onSelect([]);
      await onComplete();
    } finally {
      onBusy(false);
    }
  }
  return (
    <section
      className="request-batch-tools"
      aria-label="Selected request actions"
    >
      <div className="request-batch-toolbar">
        <strong>{selected.length} selected</strong>
        <button
          type="button"
          disabled={busy || !!action || !selectable.length}
          onClick={() =>
            onSelect([
              ...new Map(
                [...selected, ...selectable].map((request) => [
                  request.id,
                  request,
                ]),
              ).values(),
            ])
          }
        >
          Select this page
        </button>
        <button
          type="button"
          disabled={busy || !!action || !selectable.length}
          onClick={() => void selectAll()}
        >
          Select all matching pending requests
        </button>
        <button
          type="button"
          disabled={busy || !!action || !selected.length}
          onClick={() => onSelect([])}
        >
          Clear selection
        </button>
        {!later ? (
          <button
            className="primary-button"
            type="button"
            disabled={
              busy ||
              !!action ||
              !selected.length ||
              approvable.length !== selected.length
            }
            onClick={() => choose("approve")}
          >
            Approve selected ({approvable.length})
          </button>
        ) : null}
        {user.role === "director" ? (
          <button
            type="button"
            disabled={busy || !!action || !selected.length}
            onClick={() => choose(later ? "restore_review" : "review_later")}
          >
            {later ? "Restore selected" : "Review selected later"}
          </button>
        ) : null}
      </div>
      <p>
        {later
          ? "These requests stay pending until the director restores them. They are excluded from bulk approval."
          : "Selection includes pending requests in the current filters, across all pages. Changing filters clears the selection."}
      </p>
      {!later && selected.length > approvable.length ? (
        <p>
          {selected.length - approvable.length} selected request(s) are waiting
          for another approval stage. Select requests ready for your approval,
          or move them to Review later.
        </p>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {action ? (
        <div
          className="request-batch-confirmation"
          role="region"
          aria-label="Confirm selected request action"
        >
          <h3>
            {labels[action]} · {selected.length} requests
          </h3>
          <p>
            {action === "approve"
              ? "Each request goes through the usual approval and balance checks. Requests that fail a check stay unchanged; the results will show which ones need attention."
              : action === "review_later"
                ? "No approval or rejection will be recorded. The requests remain pending until you manually restore them."
                : "The requests will return to their existing approval stages. Restoring does not approve them."}
          </p>
          <ul className="request-batch-preview">
            {selected.map((request) => (
              <li key={request.id}>
                <strong>{request.employeeName}</strong>
                <span>
                  {request.leaveCategory ?? "Excuse"} · {request.startDate} to{" "}
                  {request.endDate}
                </span>
              </li>
            ))}
          </ul>
          <label>
            Optional note
            <textarea
              maxLength={2000}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              disabled={busy}
              placeholder={
                action === "review_later"
                  ? "For example: discuss March leave closer to the date"
                  : "Saved in each request’s history"
              }
            />
          </label>
          <label className="request-batch-confirm-check">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            {action === "approve" && user.role === "manager"
              ? "I have checked coverage for every selected request."
              : action === "approve" && user.role === "hr_manager"
                ? "I have verified the balance for every selected request."
                : `I have reviewed these ${selected.length} requests and want to ${action === "approve" ? "approve" : action === "review_later" ? "defer" : "restore"} them.`}
          </label>
          <div className="request-batch-toolbar">
            <button
              className="primary-button"
              type="button"
              disabled={busy || !confirmed}
              onClick={() => void submit()}
            >
              {busy
                ? `Saving ${progress} of ${selected.length}…`
                : `${labels[action]} (${selected.length})`}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setAction(null);
                onConfirming(false);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      {results.length ? (
        <div className="request-batch-results" role="status">
          <strong>
            {results.filter((result) => result.ok).length} of {results.length}{" "}
            requests updated.
          </strong>
          {results.some((result) => !result.ok) ? (
            <>
              <p>Review these requests before selecting them again:</p>
              <ul>
                {results
                  .filter((result) => !result.ok)
                  .map((result) => (
                    <li key={result.id}>
                      <a href={`/requests?id=${encodeURIComponent(result.id)}`}>
                        {result.name}
                      </a>
                      : {result.message}
                    </li>
                  ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
