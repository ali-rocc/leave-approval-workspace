"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { SecureShell } from "@/app/_components/secure-shell";
import { useWorkspaceReadCache } from "@/app/_components/workspace-cache-provider";
import {
  ListSkeleton,
  LoadingFeedback,
} from "@/app/_components/loading-feedback";
import {
  SubmissionEditor,
  type EditorAction,
  type EditorOption,
} from "./submission-editor";
import type { AuthenticatedUser } from "@/lib/domain/approval-ui";
import {
  FORM_FIELDS,
  type FormField,
  type SubmissionDetail,
  type SubmissionIssue,
  type SubmissionState,
} from "@/lib/domain/intake";

interface SummaryRow {
  id: string;
  employeeName: string;
  source_name: string;
  row_number: number | null;
  request_kind: string | null;
  state: SubmissionState;
  category: string | null;
  issues: SubmissionIssue[];
  applicant_email: string | null;
  created_at: string;
  request_id: string | null;
}
export interface SubmissionListData {
  submissions: SummaryRow[];
  total: number;
}
const stateLabels: Record<SubmissionState, string> = {
  received: "Received",
  retry_pending: "Retry scheduled",
  needs_attention: "Needs attention",
  processed: "Processed",
  dismissed: "Dismissed",
};
const date = (value: string) =>
  new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Riyadh",
  }).format(new Date(value));

async function responseData<T>(response: Response): Promise<T> {
  const body = await response.json();
  if (!response.ok)
    throw new Error(
      body.error?.message ?? "Unable to load submissions. Please try again.",
    );
  return body.data as T;
}

export function SubmissionsClient({
  user,
  initialId,
  departments,
  categories,
  testMailboxUrl,
  initialList,
  initialListUpdatedAt = 0,
}: {
  user: AuthenticatedUser;
  initialId: string | null;
  departments: EditorOption[];
  categories: EditorOption[];
  testMailboxUrl: string | null;
  initialList?: SubmissionListData;
  initialListUpdatedAt?: number;
}) {
  const readCache = useWorkspaceReadCache(`${user.id}:${user.role}`);
  const [startingList] = useState(() => {
    const key = "/api/v1/submissions?state=open&search=&limit=25&offset=0";
    if (initialList) readCache.seed(key, initialList, initialListUpdatedAt);
    return readCache.get<SubmissionListData>(key);
  });
  const [rows, setRows] = useState<SummaryRow[]>(
    startingList?.submissions ?? [],
  );
  const [total, setTotal] = useState(startingList?.total ?? 0);
  const [state, setState] = useState("open");
  const [kind, setKind] = useState("");
  const [category, setCategory] = useState("");
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState(initialId);
  const [detail, setDetail] = useState<SubmissionDetail | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(!startingList);
  const [detailLoading, setDetailLoading] = useState(Boolean(initialId));
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const listSequence = useRef(0);
  const canEdit = user.role === "hr_manager" || user.role === "director";
  const refresh = useCallback(async () => {
    const sequence = ++listSequence.current;
    setLoading(true);
    setError("");
    try {
      const parameters = new URLSearchParams({
        state,
        search: appliedSearch,
        limit: "25",
        offset: String(offset),
        ...(kind ? { kind } : {}),
        ...(category ? { category } : {}),
      });
      const url = `/api/v1/submissions?${parameters}`;
      const data = await readCache.load(url, async () => {
        const response = await fetch(url, { cache: "no-store" });
        if ([401, 403].includes(response.status)) readCache.clear();
        return responseData<SubmissionListData>(response);
      });
      if (sequence === listSequence.current) {
        setRows(data.submissions);
        setTotal(data.total);
      }
    } catch (failure) {
      if (sequence === listSequence.current)
        setError(
          failure instanceof Error
            ? failure.message
            : "Unable to load submissions",
        );
    } finally {
      if (sequence === listSequence.current) setLoading(false);
    }
  }, [state, kind, category, appliedSearch, offset, readCache]);
  useEffect(() => {
    const timer = setTimeout(() => {
      setAppliedSearch(search.trim());
      setOffset(0);
    }, 200);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    const timer = setTimeout(() => void refresh(), 0);
    return () => clearTimeout(timer);
  }, [refresh]);
  const applyDetail = useCallback((data: SubmissionDetail) => {
    setDetail(data);
    setDirty(false);
  }, []);
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    void fetch(`/api/v1/submissions/${selected}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(responseData<SubmissionDetail>)
      .then((data) => {
        if (!controller.signal.aborted) applyDetail(data);
      })
      .catch((failure) => {
        if (!controller.signal.aborted)
          setError(
            failure instanceof Error
              ? failure.message
              : "Unable to load submission",
          );
      })
      .finally(() => {
        if (!controller.signal.aborted) setDetailLoading(false);
      });
    return () => controller.abort();
  }, [selected, applyDetail]);

  async function act(input: EditorAction) {
    if (!detail || busy) return;
    if (!input.note.trim()) {
      setError("Add a note explaining this action before continuing.");
      return;
    }
    setBusy(true);
    readCache.clear();
    setError("");
    setMessage("");
    try {
      const data = await responseData<SubmissionDetail>(
        await fetch(`/api/v1/submissions/${detail.id}/actions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...input,
            version: detail.version,
          }),
        }),
      );
      applyDetail(data);
      readCache.clear();
      setMessage(
        data.state === "processed"
          ? "Correction saved. The request has entered the normal approval process."
          : data.state === "dismissed"
            ? "Submission dismissed. Its history has been retained."
            : "Action recorded. Review the remaining issues below.",
      );
      window.dispatchEvent(new Event("submissions-changed"));
      await refresh();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Unable to save the action",
      );
    } finally {
      setBusy(false);
    }
  }

  function select(id: string) {
    if (id === selected || busy) return;
    if (
      dirty &&
      !window.confirm(
        "Discard your unsaved corrections and open another submission?",
      )
    )
      return;
    setDetailLoading(true);
    setDetail(null);
    setError("");
    setMessage("");
    setSelected(id);
    window.history.replaceState(
      null,
      "",
      `/submissions?id=${encodeURIComponent(id)}`,
    );
  }
  const resolved =
    detail?.state === "processed" || detail?.state === "dismissed";

  return (
    <SecureShell active="submissions" user={user}>
      <main className="submissions-workspace">
        <header className="request-topbar">
          <div>
            <p className="page-kicker">Daily work · Intake &amp; corrections</p>
            <h1>Submission issues</h1>
            <p className="submission-intro">
              Review form errors, correct the details, and continue to
              approvals.
            </p>
          </div>
          <button
            className="submission-secondary"
            onClick={() => {
              readCache.clear();
              void refresh();
            }}
            disabled={loading}
          >
            Refresh
          </button>
        </header>
        {testMailboxUrl ? (
          <div className="submission-mailpit-note">
            <div>
              <strong>Test email inbox</strong>
              <span>
                HR and director alerts are captured locally. No email is
                delivered to real recipients.
              </span>
            </div>
            <a href={testMailboxUrl} target="_blank" rel="noreferrer">
              Open test inbox ↗
            </a>
          </div>
        ) : null}
        {error ? (
          <div className="request-inline-error" role="alert">
            {error}
          </div>
        ) : null}
        {message ? (
          <div className="submission-success" role="status">
            {message}
          </div>
        ) : null}
        <section className="submission-filters" aria-label="Submission filters">
          <label>
            Search
            <input
              value={search}
              placeholder="Employee name or email"
              onChange={(event) => {
                setSearch(event.target.value);
                setOffset(0);
              }}
            />
          </label>
          <label>
            Status
            <select
              value={state}
              onChange={(event) => {
                setState(event.target.value);
                setOffset(0);
              }}
            >
              <option value="open">Unresolved</option>
              <option value="all">All submissions</option>
              {Object.entries(stateLabels).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Request type
            <select
              value={kind}
              onChange={(event) => {
                setKind(event.target.value);
                setOffset(0);
              }}
            >
              <option value="">All types</option>
              <option value="leave">Leave</option>
              <option value="excuse">Excuse</option>
            </select>
          </label>
          <label>
            Issue type
            <select
              value={category}
              onChange={(event) => {
                setCategory(event.target.value);
                setOffset(0);
              }}
            >
              <option value="">All issues</option>
              <option value="applicant">Form details</option>
              <option value="configuration">Configuration</option>
              <option value="technical">Processing</option>
            </select>
          </label>
        </section>
        <div className="submission-columns">
          <section
            className="submission-list"
            aria-label="Submissions"
            aria-busy={loading}
          >
            <div className="submission-list-heading">
              <h2>
                {state === "open" ? "Unresolved submissions" : "Submissions"}
              </h2>
              <span>{total}</span>
            </div>
            <LoadingFeedback busy={loading} label="Updating submissions…" />
            {loading && !rows.length ? (
              <ListSkeleton label="Loading submissions…" />
            ) : !rows.length ? (
              <div className="submission-empty">
                <strong>No submissions in this view</strong>
                <p>
                  {state === "open"
                    ? "New form errors and processing issues will appear here."
                    : "Try changing the filters."}
                </p>
              </div>
            ) : (
              rows.map((row) => (
                <button
                  key={row.id}
                  className={`submission-list-item ${selected === row.id ? "selected" : ""}`}
                  onClick={() => select(row.id)}
                  disabled={busy}
                >
                  <span className={`submission-state ${row.state}`}>
                    {stateLabels[row.state]}
                  </span>
                  <strong>{row.employeeName}</strong>
                  <span>
                    {row.request_kind === "excuse"
                      ? "Excuse"
                      : row.request_kind === "leave"
                        ? "Leave"
                        : "Request type needs checking"}{" "}
                    · {date(row.created_at)}
                  </span>
                  <small>
                    {row.issues[0]?.message ??
                      (row.state === "processed"
                        ? "Request entered approvals"
                        : "Saved for processing")}
                  </small>
                </button>
              ))
            )}
            {total > 25 ? (
              <div className="submission-pagination">
                <button
                  disabled={!offset || loading}
                  onClick={() => setOffset(Math.max(0, offset - 25))}
                >
                  Previous
                </button>
                <span>
                  {offset + 1}–{Math.min(offset + 25, total)} of {total}
                </span>
                <button
                  disabled={offset + 25 >= total || loading}
                  onClick={() => setOffset(offset + 25)}
                >
                  Next
                </button>
              </div>
            ) : null}
          </section>
          <section
            className="submission-detail"
            aria-label="Submission details"
            aria-busy={detailLoading}
          >
            {detailLoading ? (
              <p className="submission-empty">Loading submission…</p>
            ) : !detail ? (
              <div className="submission-empty">
                <h2>Select a submission</h2>
                <p>
                  See the original answers, issues, and action history here.
                </p>
              </div>
            ) : (
              <>
                <header className="submission-detail-heading">
                  <div>
                    <p className="page-kicker">
                      {detail.source_name} ·{" "}
                      {detail.row_number === null
                        ? "Form response"
                        : `Row ${detail.row_number}`}
                    </p>
                    <h2>
                      {detail.current_values.employeeName ||
                        "Unknown applicant"}
                    </h2>
                    <span>{date(detail.created_at)} · Riyadh time</span>
                  </div>
                  <span className={`submission-state ${detail.state}`}>
                    {stateLabels[detail.state]}
                  </span>
                </header>
                {detail.request_id ? (
                  <div className="submission-success">
                    This submission has been processed.{" "}
                    <Link href={`/requests?id=${detail.request_id}`}>
                      Open the approval request →
                    </Link>
                  </div>
                ) : null}
                {!resolved && detail.issues.length ? (
                  <div className="submission-issues">
                    <h3>
                      {detail.category === "technical"
                        ? "Processing needs attention"
                        : "What needs to be corrected"}
                    </h3>
                    <ul>
                      {detail.issues.map((issue, index) => (
                        <li key={`${issue.field}-${index}`}>
                          <strong>
                            {canEdit && issue.field in FORM_FIELDS ? (
                              <a href={`#submission-field-${issue.field}`}>
                                {FORM_FIELDS[issue.field as FormField]}
                              </a>
                            ) : (
                              (FORM_FIELDS[issue.field as FormField] ??
                              "Processing")
                            )}
                          </strong>
                          <span>{issue.message}</span>
                        </li>
                      ))}
                    </ul>
                    {detail.next_attempt_at ? (
                      <p>
                        Next automatic retry: {date(detail.next_attempt_at)}
                      </p>
                    ) : null}
                  </div>
                ) : null}
                {!resolved && detail.category === "applicant" ? (
                  <p className="submission-contact">
                    {detail.applicant_email
                      ? `Applicant notification address: ${detail.applicant_email}`
                      : "The applicant?s email needs correction. HR and director alerts are still queued; a valid applicant address is needed for their own notification."}
                  </p>
                ) : null}
                {canEdit && !resolved ? (
                  <SubmissionEditor
                    key={`${detail.id}:${detail.version}`}
                    detail={detail}
                    departments={departments}
                    categories={categories}
                    busy={busy}
                    onAction={act}
                    onDirtyChange={setDirty}
                  />
                ) : !resolved ? (
                  <p className="submission-contact">
                    HR and the medical director can correct or retry this
                    submission.
                  </p>
                ) : null}
                <details className="submission-original">
                  <summary>Original submitted answers</summary>
                  <dl>
                    {Object.entries(detail.original_values).map(
                      ([key, value]) => (
                        <div key={key}>
                          <dt>{FORM_FIELDS[key as FormField] ?? key}</dt>
                          <dd>{value || "—"}</dd>
                        </div>
                      ),
                    )}
                  </dl>
                </details>
                <section className="submission-history">
                  <h3>Activity</h3>
                  <ol>
                    {detail.events.map((event) => (
                      <li key={event.id}>
                        <span className="submission-history-dot" />
                        <div>
                          <strong>{event.action.replaceAll("_", " ")}</strong>
                          <small>
                            {event.actor_name} · {date(event.created_at)}
                          </small>
                          {event.note ? <p>{event.note}</p> : null}
                          {Object.entries(event.changes).map(
                            ([key, change]) => (
                              <p className="submission-change" key={key}>
                                {FORM_FIELDS[key as FormField] ?? key}:{" "}
                                <del>{change.before || "blank"}</del> →{" "}
                                <ins>{change.after || "blank"}</ins>
                              </p>
                            ),
                          )}
                        </div>
                      </li>
                    ))}
                  </ol>
                </section>
                <details className="submission-original">
                  <summary>
                    Email delivery ({detail.notifications.length})
                  </summary>
                  {detail.notifications.length ? (
                    <ul>
                      {detail.notifications.map((notification, index) => (
                        <li key={index}>
                          {notification.recipient_email} — {notification.status}
                          {notification.sent_at
                            ? ` · ${date(notification.sent_at)}`
                            : ""}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>No notification jobs have been queued.</p>
                  )}
                </details>
              </>
            )}
          </section>
        </div>
      </main>
    </SecureShell>
  );
}
