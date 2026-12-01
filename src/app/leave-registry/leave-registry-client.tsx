"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWorkspaceReadCache } from "@/app/_components/workspace-cache-provider";
import {
  ListSkeleton,
  LoadingFeedback,
} from "@/app/_components/loading-feedback";

import { SecureShell, UiIcon } from "@/app/_components/secure-shell";
import {
  buildRegistryApiQuery,
  emptyRegistryFilters,
  type RegistryFilters,
} from "@/app/leave-registry/registry-filters";
import {
  parseRequestDetailPayload,
  parseRequestListPayload,
  type ApprovalStatus,
  type AuthenticatedUser,
  type RequestDetail,
  type RequestSummary,
  type RequestListPayload,
} from "@/lib/domain/approval-ui";
import type { LeaveCategory } from "@/lib/domain/leave-category";
import type { Department } from "@/lib/domain/department";

const PAGE_SIZE = 100;
const currentYear = new Date().getFullYear();

function buildBrowserQuery(filters: RegistryFilters): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (value && value !== "all") query.set(key, value);
  }
  return query.toString();
}

function formatDate(value: string): string {
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.valueOf())
    ? value
    : new Intl.DateTimeFormat("en", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "UTC",
      }).format(parsed);
}

function formatTimestamp(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.valueOf())
    ? value
    : new Intl.DateTimeFormat("en", {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(parsed);
}

function titleCase(value: string): string {
  return value
    .replaceAll("_", " ")
    .replace(/\b\w/gu, (letter) => letter.toUpperCase());
}

function statusLabel(status: ApprovalStatus): string {
  return titleCase(status);
}

function durationLabel(request: RequestSummary): string {
  if (
    request.leaveCategoryCode === "annual_leave" &&
    request.annualLeaveDays !== null
  ) {
    return `${request.annualLeaveDays} chargeable ${request.annualLeaveDays === 1 ? "day" : "days"}`;
  }
  if (request.startTime && request.endTime) {
    const [startHour = 0, startMinute = 0] = request.startTime
      .split(":")
      .map(Number);
    const [endHour = 0, endMinute = 0] = request.endTime.split(":").map(Number);
    const minutes = endHour * 60 + endMinute - startHour * 60 - startMinute;
    return `${minutes} minutes`;
  }
  const days =
    Math.round(
      (Date.parse(`${request.endDate}T00:00:00Z`) -
        Date.parse(`${request.startDate}T00:00:00Z`)) /
        86_400_000,
    ) + 1;
  return `${days} calendar ${days === 1 ? "day" : "days"}`;
}

function apiError(payload: unknown, fallback: string): string {
  if (payload && typeof payload === "object" && "error" in payload) {
    const error = (payload as { error?: unknown }).error;
    if (error && typeof error === "object" && "message" in error) {
      const message = (error as { message?: unknown }).message;
      if (typeof message === "string") return message;
    }
  }
  return fallback;
}

function RegistryDetail({
  detail,
  loading,
  onClose,
}: {
  detail: RequestDetail | null;
  loading: boolean;
  onClose: () => void;
}) {
  return (
    <>
      <button
        aria-label="Close leave record"
        className="registry-detail-backdrop"
        onClick={onClose}
        type="button"
      />
      <aside className="registry-detail" aria-label="Leave record detail">
        <button
          aria-label="Close leave record"
          className="registry-detail-close"
          onClick={onClose}
          type="button"
        >
          <UiIcon name="close" />
        </button>
        {loading || !detail ? (
          <div className="registry-detail-loading">
            <span className="auth-spinner" /> Loading record…
          </div>
        ) : (
          <>
            <header>
              <p className="page-kicker">Leave record</p>
              <h2>{detail.employeeName}</h2>
              <p>{detail.departmentName}</p>
              <span className={`request-status ${detail.status}`}>
                <i /> {statusLabel(detail.status)}
              </span>
            </header>
            <dl className="registry-detail-grid">
              <div>
                <dt>Category</dt>
                <dd>{detail.leaveCategory}</dd>
              </div>
              <div>
                <dt>Type</dt>
                <dd>{titleCase(detail.leaveType)}</dd>
              </div>
              <div>
                <dt>Dates</dt>
                <dd>
                  {formatDate(detail.startDate)} – {formatDate(detail.endDate)}
                </dd>
              </div>
              <div>
                <dt>Duration</dt>
                <dd>{durationLabel(detail)}</dd>
              </div>
              <div>
                <dt>Submitted</dt>
                <dd>{formatTimestamp(detail.submittedAt)}</dd>
              </div>
              <div>
                <dt>Source</dt>
                <dd>{titleCase(detail.source)}</dd>
              </div>
            </dl>
            <section>
              <h3>Reason</h3>
              <p>{detail.reason || "Not supplied"}</p>
            </section>
            {detail.notes ? (
              <section>
                <h3>Notes</h3>
                <p>{detail.notes}</p>
              </section>
            ) : null}
            {detail.documentUrl ? (
              <a
                className="registry-document-link"
                href={detail.documentUrl}
                rel="noreferrer"
                target="_blank"
              >
                <UiIcon name="document" /> Open supporting document
              </a>
            ) : null}
            <footer>
              <span>External request ID</span>
              <code>{detail.externalRequestId ?? "Not available"}</code>
            </footer>
          </>
        )}
      </aside>
    </>
  );
}

export function LeaveRegistryClient({
  categories,
  departments,
  initialFilters,
  initialUser,
  initialList,
  initialListUpdatedAt = 0,
}: {
  categories: Pick<LeaveCategory, "code" | "name" | "isActive">[];
  departments: Department[];
  initialFilters: RegistryFilters;
  initialUser: AuthenticatedUser;
  initialList?: RequestListPayload | undefined;
  initialListUpdatedAt?: number;
}) {
  const router = useRouter();
  const readCache = useWorkspaceReadCache(
    `${initialUser.id}:${initialUser.role}`,
  );
  const [startingList] = useState(() => {
    const key = `/api/v1/requests?${buildRegistryApiQuery(initialFilters, 0)}`;
    if (initialList) readCache.seed(key, initialList, initialListUpdatedAt);
    return readCache.get<RequestListPayload>(key);
  });
  const listSequence = useRef(0);
  const detailSequence = useRef(0);
  const [filters, setFilters] = useState(initialFilters);
  const [employeeInput, setEmployeeInput] = useState(initialFilters.employee);
  const [items, setItems] = useState<RequestSummary[]>(
    startingList?.items ?? [],
  );
  const [total, setTotal] = useState(startingList?.total ?? 0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(!startingList);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<RequestDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const apiQuery = useMemo(
    () => buildRegistryApiQuery(filters, offset),
    [filters, offset],
  );
  const employeeGroups = useMemo(() => {
    const groups = new Map<
      string,
      {
        departmentName: string;
        employeeId: string;
        name: string;
        total: number;
      }
    >();
    items.forEach((item) => {
      if (!item.employeeId) return;
      const group = groups.get(item.employeeId) ?? {
        departmentName: item.departmentName,
        employeeId: item.employeeId,
        name: item.employeeName,
        total: 0,
      };
      group.total += 1;
      groups.set(item.employeeId, group);
    });
    return [...groups.values()].sort(
      (a, b) => b.total - a.total || a.name.localeCompare(b.name),
    );
  }, [items]);

  const loadRecords = useCallback(async () => {
    const sequence = ++listSequence.current;
    setLoading(true);
    setError("");
    try {
      const parsed = await readCache.load(
        `/api/v1/requests?${apiQuery}`,
        async () => {
          const response = await fetch(`/api/v1/requests?${apiQuery}`, {
            cache: "no-store",
            credentials: "same-origin",
          });
          const payload: unknown = await response.json().catch(() => null);
          if (response.status === 401) {
            readCache.clear();
            router.replace("/login");
            throw new Error("Your session has expired.");
          }
          if (response.status === 403) {
            readCache.clear();
            router.replace("/");
            throw new Error("Your access has changed.");
          }
          if (!response.ok) {
            throw new Error(
              apiError(payload, "Leave records could not be loaded."),
            );
          }
          return parseRequestListPayload(payload);
        },
      );
      if (sequence !== listSequence.current) return;
      setItems(parsed.items);
      setTotal(parsed.total);
    } catch (failure) {
      if (sequence === listSequence.current)
        setError(
          failure instanceof Error
            ? failure.message
            : "The clinic server could not be reached. Refresh to retry.",
        );
    } finally {
      if (sequence === listSequence.current) setLoading(false);
    }
  }, [apiQuery, router, readCache]);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadRecords(), 0);
    return () => window.clearTimeout(timer);
  }, [loadRecords]);

  useEffect(() => {
    const browserQuery = buildBrowserQuery(filters);
    window.history.replaceState(
      null,
      "",
      browserQuery ? `/leave-registry?${browserQuery}` : "/leave-registry",
    );
  }, [filters]);

  async function openDetail(id: string) {
    const sequence = ++detailSequence.current;
    setSelectedId(id);
    setDetail(null);
    setDetailLoading(true);
    try {
      const response = await fetch(
        `/api/v1/requests/${encodeURIComponent(id)}`,
        {
          cache: "no-store",
          credentials: "same-origin",
        },
      );
      const payload: unknown = await response.json().catch(() => null);
      if (sequence !== detailSequence.current) return;
      if (!response.ok) {
        setError(apiError(payload, "The leave record could not be loaded."));
        setSelectedId(null);
        return;
      }
      const parsed = parseRequestDetailPayload(payload);
      if (!parsed) throw new Error("Invalid detail payload");
      if (sequence !== detailSequence.current) return;
      setDetail(parsed.request);
    } catch {
      if (sequence !== detailSequence.current) return;
      setError("The leave record could not be loaded.");
      setSelectedId(null);
    } finally {
      if (sequence === detailSequence.current) setDetailLoading(false);
    }
  }

  function updateFilter<K extends keyof RegistryFilters>(
    key: K,
    value: RegistryFilters[K],
  ) {
    setFilters((current) => ({
      ...current,
      [key]: value,
      ...(key === "year" && value !== "all" ? { from: "", to: "" } : {}),
      ...(key === "from" || key === "to" ? { year: "all" } : {}),
    }));
    setOffset(0);
  }

  const resultStart = total === 0 ? 0 : offset + 1;
  const resultEnd = Math.min(offset + items.length, total);

  return (
    <SecureShell active="leave_registry" user={initialUser}>
      <main className="registry-workspace">
        <header className="request-topbar registry-topbar">
          <div>
            <p className="page-kicker">People & leave history</p>
            <h1>Leave Registry</h1>
            <p className="workspace-description">
              Search employee leave history, supporting details and recorded
              decisions.
            </p>
          </div>
          <div className="request-user-context">
            <span>{initialUser.name}</span>
            <small>{titleCase(initialUser.role)}</small>
          </div>
        </header>

        <section className="registry-intro">
          <div>
            <h2>Leave records</h2>
            <p>
              Browse leave history by employee, category, state, source, and
              date. Annual Leave balances remain in the Annual leave workspace.
            </p>
          </div>
          <strong>
            {total} {total === 1 ? "record" : "records"}
          </strong>
        </section>

        <form
          className="registry-filters"
          onSubmit={(event) => {
            event.preventDefault();
            setFilters((current) => ({
              ...current,
              employee: employeeInput.trim(),
              employeeId: "",
            }));
            setOffset(0);
          }}
        >
          <label className="registry-employee-search">
            <span>Employee</span>
            <div>
              <UiIcon name="search" />
              <input
                onChange={(event) => setEmployeeInput(event.target.value)}
                placeholder="Search employee name"
                value={employeeInput}
              />
            </div>
          </label>
          <label>
            <span>Department</span>
            <select
              onChange={(event) =>
                updateFilter("department", event.target.value)
              }
              value={filters.department}
            >
              <option value="all">All departments</option>
              {departments.map((department) => (
                <option key={department.code} value={department.code}>
                  {department.name}
                  {department.isActive ? "" : " (inactive)"}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Category</span>
            <select
              onChange={(event) => updateFilter("category", event.target.value)}
              value={filters.category}
            >
              <option value="all">All categories</option>
              {categories.map((category) => (
                <option key={category.code} value={category.code}>
                  {category.name}
                  {category.isActive ? "" : " (inactive)"}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Status</span>
            <select
              onChange={(event) => updateFilter("status", event.target.value)}
              value={filters.status}
            >
              <option value="all">All states</option>
              <option value="pending">Pending</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </label>
          <label>
            <span>Source</span>
            <select
              onChange={(event) => updateFilter("source", event.target.value)}
              value={filters.source}
            >
              <option value="all">All sources</option>
              <option value="google_forms">Google Forms</option>
            </select>
          </label>
          <label>
            <span>Year</span>
            <select
              onChange={(event) => updateFilter("year", event.target.value)}
              value={filters.year}
            >
              <option value="all">Any year</option>
              {Array.from(
                { length: 8 },
                (_, index) => currentYear + 1 - index,
              ).map((year) => (
                <option key={year} value={year}>
                  {year}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>From</span>
            <input
              disabled={filters.year !== "all"}
              onChange={(event) => updateFilter("from", event.target.value)}
              type="date"
              value={filters.from}
            />
          </label>
          <label>
            <span>To</span>
            <input
              disabled={filters.year !== "all"}
              onChange={(event) => updateFilter("to", event.target.value)}
              type="date"
              value={filters.to}
            />
          </label>
          <div className="registry-filter-actions">
            <button className="primary-button" type="submit">
              Apply employee
            </button>
            <button
              className="secondary-button"
              onClick={() => {
                setFilters(emptyRegistryFilters);
                setEmployeeInput("");
                setOffset(0);
              }}
              type="button"
            >
              Clear filters
            </button>
          </div>
        </form>

        {employeeGroups.length > 0 && !filters.employeeId ? (
          <section
            className="registry-people"
            aria-label="Employees in results"
          >
            <header>
              <h2>Employees in these results</h2>
              <span>Select a person to focus their history</span>
            </header>
            <div>
              {employeeGroups.slice(0, 8).map((employee) => (
                <button
                  key={employee.employeeId}
                  onClick={() => {
                    setFilters((current) => ({
                      ...current,
                      employee: "",
                      employeeId: employee.employeeId,
                    }));
                    setEmployeeInput(employee.name);
                    setOffset(0);
                  }}
                  type="button"
                >
                  <span>{employee.name.slice(0, 1).toUpperCase()}</span>
                  <strong>{employee.name}</strong>
                  <small>{employee.departmentName}</small>
                  <b>{employee.total}</b>
                </button>
              ))}
            </div>
          </section>
        ) : null}

        {filters.employeeId ? (
          <button
            className="registry-focused-employee"
            onClick={() => {
              updateFilter("employeeId", "");
              setEmployeeInput("");
            }}
            type="button"
          >
            <UiIcon name="close" /> Clear selected employee
          </button>
        ) : null}

        {error ? (
          <div className="request-list-error" role="alert">
            {error}
          </div>
        ) : null}

        <section className="registry-results" aria-busy={loading}>
          <LoadingFeedback busy={loading} label="Updating leave records…" />
          {loading && items.length === 0 ? (
            <ListSkeleton label="Loading leave records…" />
          ) : items.length > 0 ? (
            items.map((request) => (
              <button
                className="registry-record-card"
                key={request.id}
                onClick={() => void openDetail(request.id)}
                type="button"
              >
                <span className="registry-record-icon">
                  <UiIcon
                    name={
                      request.leaveCategoryCode === "annual_leave"
                        ? "calendar"
                        : "document"
                    }
                  />
                </span>
                <span className="registry-record-person">
                  <strong>{request.employeeName}</strong>
                  <small>{request.departmentName}</small>
                </span>
                <span className="registry-record-category">
                  <strong>{request.leaveCategory}</strong>
                  <small>Type: {titleCase(request.leaveType)}</small>
                </span>
                <span className="registry-record-dates">
                  <strong>
                    {formatDate(request.startDate)} –{" "}
                    {formatDate(request.endDate)}
                  </strong>
                  <small>{durationLabel(request)}</small>
                </span>
                <span className={`request-status ${request.status}`}>
                  <i /> {statusLabel(request.status)}
                </span>
                <UiIcon name="chevron" />
              </button>
            ))
          ) : (
            <div className="request-empty-list">
              <span>
                <UiIcon name="document" />
              </span>
              <h2>No leave records match</h2>
              <p>Adjust the employee, category, state, or date filters.</p>
            </div>
          )}
          <footer className="request-pagination">
            <span>
              Showing {resultStart}–{resultEnd} of {total}
            </span>
            <div>
              <button
                disabled={offset === 0 || loading}
                onClick={() =>
                  setOffset((current) => Math.max(0, current - PAGE_SIZE))
                }
                type="button"
              >
                Previous
              </button>
              <button
                disabled={offset + PAGE_SIZE >= total || loading}
                onClick={() => setOffset((current) => current + PAGE_SIZE)}
                type="button"
              >
                Next
              </button>
            </div>
          </footer>
        </section>
      </main>
      {selectedId ? (
        <RegistryDetail
          detail={detail}
          loading={detailLoading}
          onClose={() => {
            ++detailSequence.current;
            setSelectedId(null);
            setDetail(null);
          }}
        />
      ) : null}
    </SecureShell>
  );
}
