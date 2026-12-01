"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";

import { SecureShell, userRoleLabel } from "@/app/_components/secure-shell";
import { useWorkspaceReadCache } from "@/app/_components/workspace-cache-provider";
import { LoadingFeedback } from "@/app/_components/loading-feedback";
import type { AuthenticatedUser } from "@/lib/domain/approval-ui";
import type {
  EmployeeExcuseBalance,
  ExcuseBalanceLedgerEntry,
  ExcuseBalanceSummary,
} from "@/lib/domain/excuse-balance";

interface DepartmentOption {
  code: string;
  name: string;
}

interface ExcuseBalanceWorkspaceProps {
  clinicName: string;
  departments: DepartmentOption[];
  user: AuthenticatedUser;
}

type BalanceStatusFilter = "active" | "all" | "archived" | "exhausted" | "low";

const BALANCE_PAGE_SIZE = 10;

class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
    readonly status: number,
  ) {
    super(message);
  }
}

function apiError(
  payload: unknown,
  fallback: string,
): {
  code: string | null;
  message: string;
} {
  if (!payload || typeof payload !== "object") {
    return { code: null, message: fallback };
  }
  const error = (payload as { error?: unknown }).error;
  if (!error || typeof error !== "object") {
    return { code: null, message: fallback };
  }
  const record = error as { code?: unknown; message?: unknown };
  return {
    code: typeof record.code === "string" ? record.code : null,
    message: typeof record.message === "string" ? record.message : fallback,
  };
}

async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: "same-origin",
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsed = apiError(payload, "The request could not be completed.");
    throw new ApiRequestError(parsed.message, parsed.code, response.status);
  }
  return payload as T;
}

export function currentRiyadhMonth(referenceDate = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    month: "2-digit",
    timeZone: "Asia/Riyadh",
    year: "numeric",
  }).formatToParts(referenceDate);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  if (!year || !month) throw new Error("Could not determine the Riyadh month");
  return `${year}-${month}`;
}

export function formatExcuseMinutes(minutes: number): string {
  const absolute = Math.abs(minutes);
  const hours = Math.floor(absolute / 60);
  const remaining = absolute % 60;
  const value = [
    hours > 0 ? `${hours}h` : "",
    remaining > 0 ? `${remaining}m` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return `${minutes < 0 ? "-" : ""}${value || "0m"}`;
}

function signedExcuseMinutes(minutes: number): string {
  return `${minutes > 0 ? "+" : ""}${formatExcuseMinutes(minutes)}`;
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Riyadh",
  }).format(date);
}

function balanceStatus(
  balance: ExcuseBalanceSummary,
): "available" | "exhausted" | "low" {
  if (balance.availableMinutes <= 0) return "exhausted";
  return balance.availableMinutes <= 60 ? "low" : "available";
}

function ledgerLabel(entry: ExcuseBalanceLedgerEntry): string {
  if (entry.entryType === "request_debit") return "Approved excuse";
  if (entry.entryType === "request_credit") return "Cancelled excuse restored";
  return "Manual adjustment";
}

function Notice({
  kind,
  message,
  onDismiss,
}: {
  kind: "error" | "success";
  message: string;
  onDismiss: () => void;
}) {
  return (
    <div
      className={`director-admin-notice ${kind}`}
      role={kind === "error" ? "alert" : "status"}
    >
      <span>{message}</span>
      <button aria-label="Dismiss message" onClick={onDismiss} type="button">
        x
      </button>
    </div>
  );
}

function LoadingPanel({ label }: { label: string }) {
  return (
    <div className="director-admin-loading" role="status">
      <span aria-hidden="true" />
      <p>{label}</p>
    </div>
  );
}

export function ExcuseBalanceWorkspace({
  clinicName,
  departments,
  user,
}: ExcuseBalanceWorkspaceProps) {
  const readCache = useWorkspaceReadCache(`${user.id}:${user.role}`);
  const listSequence = useRef(0);
  const [month, setMonth] = useState(currentRiyadhMonth);
  const [startingBalances] = useState(() =>
    readCache.get<{ data: { balances: ExcuseBalanceSummary[] } }>(
      `/api/v1/excuse-balances?month=${encodeURIComponent(month)}`,
    ),
  );
  const [balances, setBalances] = useState<ExcuseBalanceSummary[]>(
    startingBalances?.data.balances ?? [],
  );
  const [detail, setDetail] = useState<EmployeeExcuseBalance | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [loading, setLoading] = useState(!startingBalances);
  const [detailLoading, setDetailLoading] = useState(false);
  const [adjusting, setAdjusting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [departmentFilter, setDepartmentFilter] = useState("all");
  const [statusFilter, setStatusFilter] =
    useState<BalanceStatusFilter>("active");
  const [balancePage, setBalancePage] = useState(1);
  const [minutesDelta, setMinutesDelta] = useState("");
  const [adjustmentNote, setAdjustmentNote] = useState("");
  const canAdjust = user.role === "director";

  const filteredBalances = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("en");
    return balances
      .filter((balance) => {
        if (
          departmentFilter !== "all" &&
          balance.departmentCode !== departmentFilter
        ) {
          return false;
        }
        if (statusFilter === "active" && !balance.isActive) return false;
        if (statusFilter === "archived" && balance.isActive) return false;
        if (
          (statusFilter === "low" || statusFilter === "exhausted") &&
          balanceStatus(balance) !== statusFilter
        ) {
          return false;
        }
        if (!query) return true;
        return [
          balance.employeeName,
          balance.employeeEmail ?? "",
          balance.departmentName,
        ]
          .join(" ")
          .toLocaleLowerCase("en")
          .includes(query);
      })
      .sort((left, right) => {
        if (left.isActive !== right.isActive) return left.isActive ? -1 : 1;
        if (left.availableMinutes !== right.availableMinutes) {
          return left.availableMinutes - right.availableMinutes;
        }
        return left.employeeName.localeCompare(right.employeeName, "en");
      });
  }, [balances, departmentFilter, search, statusFilter]);

  const balancePageCount = Math.max(
    1,
    Math.ceil(filteredBalances.length / BALANCE_PAGE_SIZE),
  );
  const currentBalancePage = Math.min(balancePage, balancePageCount);
  const pagedBalances = filteredBalances.slice(
    (currentBalancePage - 1) * BALANCE_PAGE_SIZE,
    currentBalancePage * BALANCE_PAGE_SIZE,
  );
  const visibleBalanceStart =
    filteredBalances.length === 0
      ? 0
      : (currentBalancePage - 1) * BALANCE_PAGE_SIZE + 1;
  const visibleBalanceEnd = Math.min(
    currentBalancePage * BALANCE_PAGE_SIZE,
    filteredBalances.length,
  );

  const totals = useMemo(
    () =>
      balances.reduce(
        (summary, balance) => ({
          allowance: summary.allowance + balance.entitlementMinutes,
          available: summary.available + balance.availableMinutes,
          pending: summary.pending + balance.pendingMinutes,
          used: summary.used + balance.usedMinutes,
        }),
        { allowance: 0, available: 0, pending: 0, used: 0 },
      ),
    [balances],
  );

  const loadBalances = useCallback(
    async (nextMonth: string, signal?: AbortSignal) => {
      const sequence = ++listSequence.current;
      setLoading(true);
      setError(null);
      try {
        const url = `/api/v1/excuse-balances?month=${encodeURIComponent(nextMonth)}`;
        const response = await readCache.load(url, () =>
          apiRequest<{
            data: { balances: ExcuseBalanceSummary[]; month: string };
          }>(url),
        );
        if (signal?.aborted || sequence !== listSequence.current) return;
        setBalances(response.data.balances);
        setBalancePage(1);
        setDetailOpen(false);
        setDetail((current) =>
          current?.balance.month === nextMonth ? current : null,
        );
      } catch (loadError) {
        if (signal?.aborted || sequence !== listSequence.current) return;
        if (
          loadError instanceof DOMException &&
          loadError.name === "AbortError"
        ) {
          return;
        }
        setError(
          loadError instanceof Error
            ? loadError.message
            : "Excuse balances could not be loaded.",
        );
      } finally {
        if (!signal?.aborted && sequence === listSequence.current)
          setLoading(false);
      }
    },
    [readCache],
  );

  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) {
        void loadBalances(month, controller.signal);
      }
    });
    return () => controller.abort();
  }, [loadBalances, month]);

  async function loadDetail(employeeId: string) {
    setDetailOpen(true);
    setDetailLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const response = await apiRequest<{
        data: { detail: EmployeeExcuseBalance };
      }>(
        `/api/v1/excuse-balances/${encodeURIComponent(employeeId)}?month=${encodeURIComponent(month)}`,
      );
      setDetail(response.data.detail);
      readCache.clear();
      setMinutesDelta("");
      setAdjustmentNote("");
    } catch (detailError) {
      setError(
        detailError instanceof Error
          ? detailError.message
          : "The employee balance could not be loaded.",
      );
    } finally {
      setDetailLoading(false);
    }
  }

  async function submitAdjustment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canAdjust || !detail || adjusting) return;
    const parsedMinutes = Number(minutesDelta);
    if (
      !Number.isInteger(parsedMinutes) ||
      parsedMinutes === 0 ||
      parsedMinutes % 30 !== 0
    ) {
      setError("Enter a non-zero adjustment in 30-minute increments.");
      return;
    }
    if (!adjustmentNote.trim()) {
      setError("A reason is required for every balance adjustment.");
      return;
    }

    setAdjusting(true);
    setError(null);
    setSuccess(null);
    try {
      const response = await apiRequest<{
        data: { detail: EmployeeExcuseBalance };
      }>(
        `/api/v1/excuse-balances/${encodeURIComponent(detail.balance.employeeId)}/adjustments`,
        {
          method: "POST",
          body: JSON.stringify({
            minutesDelta: parsedMinutes,
            month,
            note: adjustmentNote.trim(),
            version: detail.balance.version,
          }),
        },
      );
      setDetail(response.data.detail);
      setMinutesDelta("");
      setAdjustmentNote("");
      setSuccess(
        `${signedExcuseMinutes(parsedMinutes)} recorded for ${response.data.detail.balance.employeeName}.`,
      );
      await loadBalances(month);
    } catch (adjustmentError) {
      if (
        adjustmentError instanceof ApiRequestError &&
        adjustmentError.code === "VERSION_CONFLICT"
      ) {
        await loadDetail(detail.balance.employeeId);
        setError(
          "This balance changed in another session. Its latest value is shown; review it before submitting another adjustment.",
        );
        return;
      }
      setError(
        adjustmentError instanceof Error
          ? adjustmentError.message
          : "The adjustment could not be saved.",
      );
    } finally {
      setAdjusting(false);
    }
  }

  return (
    <SecureShell active="excuse_balances" clinicName={clinicName} user={user}>
      <main className="request-workspace annual-leave-workspace-page excuse-balance-workspace-page">
        <header className="request-topbar">
          <div>
            <p className="page-kicker">{userRoleLabel(user.role)} workspace</p>
            <h1>Excuse hours</h1>
            <p className="workspace-description">
              Track monthly allowances, used hours and balance adjustments for
              your team.
            </p>
          </div>
          <div className="request-user-context">
            <span>{user.name}</span>
            <small>
              {canAdjust
                ? "Monthly allowance administration and audit history"
                : "Read-only balances and audit history"}
            </small>
          </div>
        </header>

        <section
          aria-label="Monthly excuse balances"
          className="annual-leave-page-panel"
        >
          <div className="settings-section wide-section director-admin-section annual-leave-settings-section">
            <div className="section-copy annual-leave-heading">
              <div>
                <h3>Monthly excuse balances</h3>
                <p>
                  Every employee receives four hours each month. Final approval
                  deducts the requested time; pending requests are shown
                  separately.
                </p>
                {!canAdjust ? (
                  <span className="annual-read-only-badge">
                    Read-only {user.role} access
                  </span>
                ) : null}
              </div>
              <label>
                <span>Allowance month</span>
                <input
                  aria-label="Excuse allowance month"
                  onChange={(event) => {
                    setMonth(event.target.value);
                    setBalancePage(1);
                  }}
                  type="month"
                  value={month}
                />
              </label>
            </div>

            {error ? (
              <Notice
                kind="error"
                message={error}
                onDismiss={() => setError(null)}
              />
            ) : null}
            {success ? (
              <Notice
                kind="success"
                message={success}
                onDismiss={() => setSuccess(null)}
              />
            ) : null}

            <div
              className="annual-balance-overview"
              aria-label="Balance totals"
            >
              <article>
                <small>Employees</small>
                <strong>{balances.length}</strong>
              </article>
              <article>
                <small>Allowance</small>
                <strong>{formatExcuseMinutes(totals.allowance)}</strong>
              </article>
              <article>
                <small>Approved used</small>
                <strong>{formatExcuseMinutes(totals.used)}</strong>
              </article>
              <article>
                <small>Pending</small>
                <strong>{formatExcuseMinutes(totals.pending)}</strong>
              </article>
              <article>
                <small>Available</small>
                <strong>{formatExcuseMinutes(totals.available)}</strong>
              </article>
            </div>

            <div className="annual-balance-filters">
              <label className="employee-search-control">
                <span className="sr-only">Search excuse balances</span>
                <input
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setBalancePage(1);
                  }}
                  placeholder="Search employee or email..."
                  type="search"
                  value={search}
                />
              </label>
              <label>
                <span className="sr-only">Filter balances by department</span>
                <select
                  aria-label="Filter balances by department"
                  onChange={(event) => {
                    setDepartmentFilter(event.target.value);
                    setBalancePage(1);
                  }}
                  value={departmentFilter}
                >
                  <option value="all">All departments</option>
                  {departments.map((department) => (
                    <option key={department.code} value={department.code}>
                      {department.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span className="sr-only">Filter balance status</span>
                <select
                  aria-label="Filter balance status"
                  onChange={(event) => {
                    setStatusFilter(event.target.value as BalanceStatusFilter);
                    setBalancePage(1);
                  }}
                  value={statusFilter}
                >
                  <option value="active">Active employees</option>
                  <option value="archived">Archived employees</option>
                  <option value="low">Low balance (up to 1 hour)</option>
                  <option value="exhausted">No available time</option>
                  <option value="all">All balances</option>
                </select>
              </label>
              <button
                className="secondary-button"
                disabled={loading}
                onClick={() => {
                  readCache.clear();
                  void loadBalances(month);
                }}
                type="button"
              >
                {loading ? "Refreshing..." : "Refresh"}
              </button>
            </div>

            <div className="annual-balance-workspace">
              <div className="annual-balance-list" aria-busy={loading}>
                <LoadingFeedback busy={loading} label="Updating balances…" />
                <div className="annual-balance-list-head">
                  <span>Employee</span>
                  <span>Allowance</span>
                  <span>Used</span>
                  <span>Pending</span>
                  <span>Available</span>
                </div>
                {loading && balances.length === 0 ? (
                  <LoadingPanel label="Loading excuse balances..." />
                ) : filteredBalances.length === 0 ? (
                  <div className="employee-directory-empty">
                    <strong>No balances match these filters</strong>
                    <p>Try another month, employee, department, or status.</p>
                  </div>
                ) : (
                  pagedBalances.map((balance) => {
                    const status = balanceStatus(balance);
                    const selected =
                      detail?.balance.employeeId === balance.employeeId;
                    const adjustedAllowance =
                      balance.entitlementMinutes + balance.adjustmentMinutes;
                    const progress =
                      adjustedAllowance > 0
                        ? Math.max(
                            0,
                            Math.min(
                              100,
                              (balance.availableMinutes / adjustedAllowance) *
                                100,
                            ),
                          )
                        : 0;
                    return (
                      <button
                        className={`annual-balance-row ${status}${selected ? " selected" : ""}`}
                        key={`${balance.employeeId}:${balance.month}`}
                        onClick={() => void loadDetail(balance.employeeId)}
                        type="button"
                      >
                        <span>
                          <strong>{balance.employeeName}</strong>
                          <small>
                            {balance.departmentName}
                            {!balance.isActive ? " - Archived" : ""}
                          </small>
                          <i aria-hidden="true">
                            <b style={{ width: `${progress}%` }} />
                          </i>
                        </span>
                        <b>{formatExcuseMinutes(balance.entitlementMinutes)}</b>
                        <b>{formatExcuseMinutes(balance.usedMinutes)}</b>
                        <b>{formatExcuseMinutes(balance.pendingMinutes)}</b>
                        <strong>
                          {formatExcuseMinutes(balance.availableMinutes)}
                        </strong>
                      </button>
                    );
                  })
                )}
                {filteredBalances.length > 0 ? (
                  <div className="balance-pagination" aria-live="polite">
                    <span>
                      {visibleBalanceStart}-{visibleBalanceEnd} of{" "}
                      {filteredBalances.length}
                    </span>
                    <div>
                      <button
                        disabled={currentBalancePage === 1}
                        onClick={() =>
                          setBalancePage(Math.max(1, currentBalancePage - 1))
                        }
                        type="button"
                      >
                        Previous
                      </button>
                      <strong>
                        Page {currentBalancePage} of {balancePageCount}
                      </strong>
                      <button
                        disabled={currentBalancePage === balancePageCount}
                        onClick={() =>
                          setBalancePage(
                            Math.min(balancePageCount, currentBalancePage + 1),
                          )
                        }
                        type="button"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>

              {detailOpen ? (
                <button
                  aria-label="Close employee balance details"
                  className="balance-detail-backdrop"
                  onClick={() => setDetailOpen(false)}
                  type="button"
                />
              ) : null}
              <aside
                aria-busy={detailLoading}
                className={`annual-balance-detail${detailOpen ? " has-detail" : ""}`}
              >
                {detailOpen ? (
                  <button
                    aria-label="Close balance details"
                    className="balance-detail-close"
                    onClick={() => setDetailOpen(false)}
                    type="button"
                  >
                    Close
                  </button>
                ) : null}
                {detailLoading ? (
                  <LoadingPanel label="Loading balance history..." />
                ) : detail ? (
                  <>
                    <header>
                      <div>
                        <small>{detail.balance.departmentName}</small>
                        <h4>{detail.balance.employeeName}</h4>
                        <span>
                          {detail.balance.employeeEmail ?? "No email saved"}
                        </span>
                      </div>
                      <span
                        className={`annual-balance-status ${balanceStatus(detail.balance)}`}
                      >
                        {formatExcuseMinutes(detail.balance.availableMinutes)}{" "}
                        available
                      </span>
                    </header>

                    <dl className="annual-balance-breakdown">
                      <div>
                        <dt>Monthly allowance</dt>
                        <dd>
                          {formatExcuseMinutes(
                            detail.balance.entitlementMinutes,
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt>Adjustments</dt>
                        <dd>
                          {signedExcuseMinutes(
                            detail.balance.adjustmentMinutes,
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt>Approved used</dt>
                        <dd>
                          {formatExcuseMinutes(detail.balance.usedMinutes)}
                        </dd>
                      </div>
                      <div>
                        <dt>Pending requests</dt>
                        <dd>
                          {formatExcuseMinutes(detail.balance.pendingMinutes)}
                        </dd>
                      </div>
                    </dl>

                    {canAdjust ? (
                      <form
                        className="annual-adjustment-form"
                        onSubmit={(event) => void submitAdjustment(event)}
                      >
                        <div>
                          <strong>Adjust balance</strong>
                          <small>
                            Add or remove time in 30-minute increments. Every
                            change is audited.
                          </small>
                        </div>
                        <label>
                          <span>Minutes</span>
                          <input
                            max={1_440}
                            min={-1_440}
                            onChange={(event) =>
                              setMinutesDelta(event.target.value)
                            }
                            placeholder="+30 or -60"
                            required
                            step={30}
                            type="number"
                            value={minutesDelta}
                          />
                        </label>
                        <label>
                          <span>Reason for adjustment</span>
                          <textarea
                            maxLength={1_000}
                            onChange={(event) =>
                              setAdjustmentNote(event.target.value)
                            }
                            placeholder="Explain why this balance is changing..."
                            required
                            rows={3}
                            value={adjustmentNote}
                          />
                        </label>
                        <button
                          className="primary-button"
                          disabled={
                            adjusting ||
                            !adjustmentNote.trim() ||
                            !minutesDelta ||
                            Number(minutesDelta) === 0
                          }
                          type="submit"
                        >
                          {adjusting ? "Saving..." : "Record adjustment"}
                        </button>
                      </form>
                    ) : (
                      <div className="annual-manager-read-only-note">
                        <strong>Read-only balance</strong>
                        <p>
                          {user.role === "viewer"
                            ? "Viewers"
                            : user.role === "hr_manager"
                              ? "HR Managers"
                              : "Direct Supervisors"}{" "}
                          can review allowance, approved usage, pending demand,
                          and history. Only a Medical Director can record an
                          adjustment.
                        </p>
                      </div>
                    )}

                    <section className="annual-ledger">
                      <div>
                        <strong>Balance history</strong>
                        <small>{detail.ledger.length} audited entries</small>
                      </div>
                      {detail.ledger.length === 0 ? (
                        <p>
                          No balance transactions were recorded for {month}.
                        </p>
                      ) : (
                        <ol>
                          {detail.ledger.map((entry) => (
                            <li key={entry.id}>
                              <span
                                className={
                                  entry.minutesDelta >= 0 ? "credit" : "debit"
                                }
                              >
                                {signedExcuseMinutes(entry.minutesDelta)}
                              </span>
                              <div>
                                <strong>{ledgerLabel(entry)}</strong>
                                <small>
                                  {formatDateTime(entry.createdAt)} -{" "}
                                  {entry.actorName ?? "System"}
                                </small>
                                {entry.note ? <p>{entry.note}</p> : null}
                                {entry.leaveRequestId &&
                                user.role !== "viewer" ? (
                                  <Link
                                    href={`/requests?id=${encodeURIComponent(entry.leaveRequestId)}`}
                                  >
                                    Open request
                                  </Link>
                                ) : null}
                              </div>
                            </li>
                          ))}
                        </ol>
                      )}
                    </section>
                  </>
                ) : (
                  <div className="annual-balance-empty-detail">
                    <strong>Select an employee</strong>
                    <p>
                      Review their monthly allowance, pending time, and audit
                      history.
                    </p>
                  </div>
                )}
              </aside>
            </div>

            <div className="employee-directory-note">
              <strong>How deductions work</strong>
              <p>
                Pending requests show projected demand. Only final approval uses
                the monthly allowance, and cancelling an approved excuse
                restores the exact time. Rejected requests do not use it.
              </p>
            </div>
          </div>
        </section>
      </main>
    </SecureShell>
  );
}
