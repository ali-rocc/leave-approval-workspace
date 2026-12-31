"use client";

import Link from "next/link";
import { EmployeeExportButton } from "./employee-export-button";
import { EmployeeRegistryExport } from "./employee-registry-export";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { AuthUser, UserRole } from "@/lib/domain/auth";
import type {
  AnnualLeaveBalanceSummary,
  AnnualLeaveEmployeeDetail,
  AnnualLeaveLedgerEntry,
} from "@/lib/domain/annual-leave";
import type { RosterEmployee } from "@/lib/domain/employee";
import type {
  DepartmentManagerAssignment,
  DepartmentManagerOption,
} from "@/lib/domain/department-manager";
import type { ApprovalMode } from "@/lib/domain/leave-request";

export type DirectorSettingsTab = "employees" | "workflow" | "users";

export interface DepartmentOption {
  code: string;
  name: string;
}

interface DirectorSettingsPanelsProps {
  activeTab: DirectorSettingsTab;
  currentUser: AuthUser;
  departments: DepartmentOption[];
  onDirectoryChanged: () => Promise<void>;
  onSelectTab: (tab: DirectorSettingsTab) => void;
}

interface WorkflowSettings {
  approvalMode: ApprovalMode;
  updatedAt: string;
}

type DirectoryEmployee = RosterEmployee;

type EmployeeStatusFilter = "active" | "archived" | "all";

type AnnualBalanceStatusFilter =
  "all" | "active" | "archived" | "low" | "exhausted";

interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
    details?: Array<{ field?: string; message?: string }>;
  };
}

class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

interface TemporaryCredential {
  displayName: string;
  email: string;
  password: string;
  kind: "created" | "reset";
}

const roleOptions: Array<{ value: UserRole; label: string }> = [
  { value: "viewer", label: "Viewer" },
  { value: "manager", label: "Direct Supervisor" },
  { value: "hr_manager", label: "HR Manager" },
  { value: "director", label: "Medical Director" },
];

function roleLabel(role: UserRole): string {
  return roleOptions.find((option) => option.value === role)?.label ?? role;
}

export function buildUserUpdateRequestBody(
  changes: Partial<AuthUser>,
  unassignDepartments: boolean,
): Partial<AuthUser> & { unassignDepartments?: true } {
  return {
    ...changes,
    ...(unassignDepartments ? { unassignDepartments: true as const } : {}),
  };
}

export function departmentManagerRoutingExplanation(
  approvalMode: ApprovalMode,
): string {
  void approvalMode;
  return "The Direct Supervisor selected in the form reviews first. If that email is missing or is not linked to an active Direct Supervisor account, the department supervisor assignment is used as the fallback.";
}

export function departmentManagerOptionLabel(
  manager: DepartmentManagerOption,
): string {
  return `${manager.displayName} - ${manager.email}`;
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function userInitials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

function generateTemporaryPassword(): string {
  const alphabet =
    "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
  const values = new Uint32Array(18);
  crypto.getRandomValues(values);
  return Array.from(values, (value) => alphabet[value % alphabet.length]).join(
    "",
  );
}

async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: "same-origin",
    cache: "no-store",
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // A useful fallback is returned below when the server has no JSON body.
  }

  if (!response.ok) {
    if (response.status === 401 && typeof window !== "undefined") {
      // A full navigation clears cached private data after the session changes.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/login");
    }
    const errorBody = body as ApiErrorBody | null;
    const detail = errorBody?.error?.details?.[0]?.message;
    throw new ApiRequestError(
      detail ??
        errorBody?.error?.message ??
        `The operation failed (${response.status}).`,
      errorBody?.error?.code ?? null,
      response.status,
    );
  }

  return body as T;
}

function LoadingPanel({ label }: { label: string }) {
  return (
    <div className="director-admin-loading" role="status">
      <span aria-hidden="true" />
      <p>{label}</p>
    </div>
  );
}

function PanelNotice({
  kind,
  message,
  onDismiss,
}: {
  kind: "error" | "success";
  message: string;
  onDismiss?: () => void;
}) {
  return (
    <div
      className={`director-admin-notice ${kind}`}
      role={kind === "error" ? "alert" : "status"}
    >
      <span>{message}</span>
      {onDismiss ? (
        <button type="button" onClick={onDismiss} aria-label="Dismiss message">
          ×
        </button>
      ) : null}
    </div>
  );
}

function WorkflowSettingsPanel({
  onSelectTab,
}: {
  onSelectTab: (tab: DirectorSettingsTab) => void;
}) {
  const [settings, setSettings] = useState<WorkflowSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [managerAssignments, setManagerAssignments] = useState<
    DepartmentManagerAssignment[]
  >([]);
  const [managerOptions, setManagerOptions] = useState<
    DepartmentManagerOption[]
  >([]);
  const [routingLoading, setRoutingLoading] = useState(true);
  const [routingError, setRoutingError] = useState<string | null>(null);
  const [busyDepartments, setBusyDepartments] = useState<Set<string>>(
    () => new Set(),
  );
  const [routingNotices, setRoutingNotices] = useState<
    Record<string, { kind: "error" | "success"; message: string }>
  >({});

  async function loadSettings(signal?: AbortSignal) {
    setLoading(true);
    setError(null);
    try {
      const response = await apiRequest<{ data: WorkflowSettings }>(
        "/api/v1/settings/workflow",
        signal ? { signal } : undefined,
      );
      setSettings(response.data);
    } catch (loadError) {
      if (
        loadError instanceof DOMException &&
        loadError.name === "AbortError"
      ) {
        return;
      }
      setError(
        loadError instanceof Error
          ? loadError.message
          : "Workflow settings could not be loaded.",
      );
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  async function loadDepartmentManagers(signal?: AbortSignal) {
    setRoutingLoading(true);
    setRoutingError(null);
    try {
      const response = await apiRequest<{
        data: {
          assignments: DepartmentManagerAssignment[];
          managers: DepartmentManagerOption[];
        };
      }>(
        "/api/v1/settings/department-managers",
        signal ? { signal } : undefined,
      );
      setManagerAssignments(response.data.assignments);
      setManagerOptions(response.data.managers);
    } catch (loadError) {
      if (
        loadError instanceof DOMException &&
        loadError.name === "AbortError"
      ) {
        return;
      }
      setRoutingError(
        loadError instanceof Error
          ? loadError.message
          : "Department supervisor assignments could not be loaded.",
      );
    } finally {
      if (!signal?.aborted) setRoutingLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) {
        void loadSettings(controller.signal);
        void loadDepartmentManagers(controller.signal);
      }
    });
    return () => controller.abort();
  }, []);

  function replaceManagerAssignment(
    updated: DepartmentManagerAssignment,
  ): void {
    setManagerAssignments((current) =>
      current.map((assignment) =>
        assignment.departmentCode === updated.departmentCode
          ? updated
          : assignment,
      ),
    );
  }

  function setDepartmentBusy(departmentCode: string, busy: boolean): void {
    setBusyDepartments((current) => {
      const next = new Set(current);
      if (busy) next.add(departmentCode);
      else next.delete(departmentCode);
      return next;
    });
  }

  async function selectDepartmentManager(
    assignment: DepartmentManagerAssignment,
    managerUserId: string | null,
  ): Promise<void> {
    if (
      busyDepartments.has(assignment.departmentCode) ||
      managerUserId === assignment.manager?.id ||
      (managerUserId === null && assignment.manager === null)
    ) {
      return;
    }

    const nextManager =
      managerOptions.find((manager) => manager.id === managerUserId) ?? null;
    const optimisticAssignment = { ...assignment, manager: nextManager };
    replaceManagerAssignment(optimisticAssignment);
    setDepartmentBusy(assignment.departmentCode, true);
    setRoutingNotices((current) => {
      const next = { ...current };
      delete next[assignment.departmentCode];
      return next;
    });

    try {
      const response = await apiRequest<{
        data: { assignment: DepartmentManagerAssignment };
      }>(
        `/api/v1/settings/department-managers/${encodeURIComponent(assignment.departmentCode)}`,
        {
          method: "PATCH",
          body: JSON.stringify({
            managerUserId,
            version: assignment.version,
          }),
        },
      );
      replaceManagerAssignment(response.data.assignment);
      setRoutingNotices((current) => ({
        ...current,
        [assignment.departmentCode]: {
          kind: "success",
          message: "Saved in Supabase",
        },
      }));
    } catch (saveError) {
      replaceManagerAssignment(assignment);
      const stale =
        saveError instanceof ApiRequestError && saveError.status === 409;
      setRoutingNotices((current) => ({
        ...current,
        [assignment.departmentCode]: {
          kind: "error",
          message: stale
            ? "This assignment changed elsewhere. Refresh and try again."
            : saveError instanceof Error
              ? saveError.message
              : "The department supervisor could not be saved.",
        },
      }));
    } finally {
      setDepartmentBusy(assignment.departmentCode, false);
    }
  }

  if (loading) return <LoadingPanel label="Loading workflow settings…" />;

  if (!settings) {
    return (
      <div className="settings-section director-admin-empty">
        <PanelNotice
          kind="error"
          message={error ?? "Workflow settings are unavailable."}
        />
        <button
          className="secondary-button"
          type="button"
          onClick={() => void loadSettings()}
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="settings-section director-admin-section">
      <div className="section-copy">
        <h3>Approval workflow</h3>
        <p>
          Every request follows the same controlled three-stage review. The
          sequence is fixed so coverage, balances, and final clinical approval
          are always checked in order.
        </p>
      </div>

      {error ? (
        <PanelNotice
          kind="error"
          message={error}
          onDismiss={() => setError(null)}
        />
      ) : null}
      <div className="workflow-mode-grid" aria-label="Fixed approval workflow">
        <section
          className="workflow-mode-card selected"
          style={{ gridColumn: "1 / -1" }}
        >
          <span className="workflow-mode-card-topline">
            <span className="workflow-mode-radio" aria-hidden="true" />
            <span className="workflow-mode-eyebrow">Three required stages</span>
            <strong>Active</strong>
          </span>
          <span className="workflow-mode-title">
            Direct Supervisor - HR Manager - Medical Director
          </span>
          <span className="workflow-mode-description">
            The Direct Supervisor confirms department coverage, HR verifies the
            employee balance, and the Medical Director records the final
            decision.
          </span>
          <span className="workflow-mode-steps" aria-hidden="true">
            {[
              "Request submitted",
              "Direct Supervisor confirms coverage",
              "HR Manager verifies balance",
              "Medical Director decides",
            ].map((step, index) => (
              <span key={step}>
                <i>{index + 1}</i>
                {step}
              </span>
            ))}
          </span>
        </section>
      </div>

      <div className="workflow-snapshot-note">
        <strong>Fixed review controls</strong>
        <p>
          Supervisor approval requires a coverage confirmation. HR approval
          requires a balance verification. Neither stage records the final
          decision; only the Medical Director completes the workflow.
        </p>
      </div>

      <div className="director-admin-actions">
        <span>
          Workflow configuration verified {formatDateTime(settings.updatedAt)}
          {" - Saved in Supabase"}
        </span>
      </div>

      <section
        className="department-manager-routing"
        aria-labelledby="department-manager-routing-title"
      >
        <div className="department-manager-routing-heading">
          <div>
            <p className="page-kicker">Supervisor ownership</p>
            <h3 id="department-manager-routing-title">
              Department supervisors
            </h3>
            <p>
              Assign one active Direct Supervisor account to each department so
              requests still reach the correct first reviewer when the email
              selected in the form cannot be matched. The same supervisor can be
              assigned to multiple departments, such as Dental Assistants,
              Sterilization, and Radiology.
            </p>
          </div>
          <div className="department-manager-routing-actions">
            <button
              className="secondary-button"
              disabled={routingLoading || busyDepartments.size > 0}
              type="button"
              onClick={() => void loadDepartmentManagers()}
            >
              Refresh
            </button>
            <button
              className="secondary-button"
              type="button"
              onClick={() => onSelectTab("users")}
            >
              Manage accounts
            </button>
          </div>
        </div>

        <div className="department-routing-context staged">
          <strong>First-stage supervisor routing</strong>
          <p>{departmentManagerRoutingExplanation(settings.approvalMode)}</p>
        </div>

        {routingLoading ? (
          <div className="department-routing-loading" role="status">
            <span aria-hidden="true" />
            Loading department assignments…
          </div>
        ) : routingError ? (
          <div className="department-routing-retry">
            <PanelNotice kind="error" message={routingError} />
            <button
              className="secondary-button"
              type="button"
              onClick={() => void loadDepartmentManagers()}
            >
              Try again
            </button>
          </div>
        ) : (
          <>
            <div className="department-routing-summary">
              <span>
                <strong>
                  {
                    managerAssignments.filter(
                      (assignment) => assignment.manager !== null,
                    ).length
                  }
                </strong>
                <small>of {managerAssignments.length} assigned</small>
              </span>
              <p>
                Changes are saved immediately and affect new or reopened
                requests. Current requests keep their saved assignment.
              </p>
            </div>

            {managerOptions.length === 0 ? (
              <div className="department-manager-empty">
                <div>
                  <strong>No active Direct Supervisor accounts</strong>
                  <p>
                    Create or promote a user to Direct Supervisor before
                    assigning department coverage.
                  </p>
                </div>
                <button
                  className="primary-button"
                  type="button"
                  onClick={() => onSelectTab("users")}
                >
                  Create Direct Supervisor account
                </button>
              </div>
            ) : null}

            <div className="department-manager-table">
              <div className="department-manager-table-head" aria-hidden="true">
                <span>Department</span>
                <span>Fallback supervisor</span>
                <span>Status</span>
              </div>
              {managerAssignments.map((assignment) => {
                const busy = busyDepartments.has(assignment.departmentCode);
                const notice = routingNotices[assignment.departmentCode];
                return (
                  <div
                    className="department-manager-row"
                    key={assignment.departmentCode}
                  >
                    <span className="department-manager-department">
                      <strong>{assignment.departmentName}</strong>
                      <small>
                        {assignment.employeeCount}{" "}
                        {assignment.employeeCount === 1
                          ? "active employee"
                          : "active employees"}
                      </small>
                    </span>
                    <label className="department-manager-select">
                      <span className="sr-only">
                        Supervisor for {assignment.departmentName}
                      </span>
                      <select
                        aria-label={`Supervisor for ${assignment.departmentName}`}
                        disabled={busy || managerOptions.length === 0}
                        value={assignment.manager?.id ?? ""}
                        onChange={(event) =>
                          void selectDepartmentManager(
                            assignment,
                            event.target.value || null,
                          )
                        }
                      >
                        <option value="">No supervisor assigned</option>
                        {managerOptions.map((manager) => (
                          <option key={manager.id} value={manager.id}>
                            {departmentManagerOptionLabel(manager)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <span
                      className={`department-manager-status ${
                        busy
                          ? "saving"
                          : notice?.kind === "error"
                            ? "error"
                            : assignment.manager
                              ? "assigned"
                              : "unassigned"
                      }`}
                      role={
                        notice?.kind === "error"
                          ? "alert"
                          : busy || notice?.kind === "success"
                            ? "status"
                            : undefined
                      }
                    >
                      {busy
                        ? "Saving…"
                        : (notice?.message ??
                          (assignment.manager
                            ? "Assigned"
                            : "Needs supervisor"))}
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="workflow-snapshot-note department-routing-note">
              <strong>Request assignments are snapshots</strong>
              <p>
                Updating a department supervisor does not silently move requests
                already in progress. Medical Directors can reassign those
                requests from the Requests workspace when needed.
              </p>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function parseAliases(value: string): string[] {
  const seen = new Set<string>();
  const aliases: string[] = [];
  for (const part of value.split(/[\n,;]+/u)) {
    const alias = part.trim();
    const key = alias.toLocaleLowerCase("en");
    if (!alias || seen.has(key)) continue;
    seen.add(key);
    aliases.push(alias);
  }
  return aliases;
}

export function validateEmployeeEmail(value: string): string | null {
  const email = value.trim();
  if (!email) return "Enter the employee's personal email address.";
  if (email.length > 254) {
    return "Email addresses must contain 254 characters or fewer.";
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) {
    return "Enter a valid email address, such as name@example.com.";
  }
  return null;
}

export function validateEmployeeBirthDate(value: string): string | null {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) {
    return "Enter a valid birthdate.";
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    return "Enter a valid birthdate.";
  }
  if (value < "1900-01-01") {
    return "Birthdates must be on or after January 1, 1900.";
  }
  if (value > currentRiyadhDate()) return "Birthdate cannot be in the future.";
  return null;
}

export function upsertRosterEmployee(
  current: readonly RosterEmployee[],
  updated: RosterEmployee,
): RosterEmployee[] {
  if (!current.some((employee) => employee.id === updated.id)) {
    return [...current, updated];
  }
  return current.map((employee) =>
    employee.id === updated.id ? updated : employee,
  );
}

export function employeeCreateSuccessMessage(
  employee: RosterEmployee,
  restored: boolean,
): string {
  const doctor = employee.departmentCode === "doctors";
  if (restored) {
    return doctor
      ? `${employee.displayName} already existed in the archive and was restored. Review attendance in Doctor schedules when needed.`
      : `${employee.displayName} already existed in the archive and was restored to the active roster.`;
  }
  return doctor
    ? `${employee.displayName} was added. Set attendance in Doctor schedules when needed.`
    : `${employee.displayName} was added to the active roster.`;
}

function currentRiyadhDate(): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    day: "2-digit",
    month: "2-digit",
    timeZone: "Asia/Riyadh",
    year: "numeric",
  }).formatToParts(new Date());
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((value) => value.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function formatBirthday(value: string): string {
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("en", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(parsed);
}

function EmployeesSettingsPanel({
  departments,
  onDirectoryChanged,
  canExport,
}: {
  departments: DepartmentOption[];
  onDirectoryChanged: () => Promise<void>;
  canExport: boolean;
}) {
  const defaultDepartmentCode =
    departments.find((department) => department.code === "doctors")?.code ??
    departments[0]?.code ??
    "";
  const [employees, setEmployees] = useState<DirectoryEmployee[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [busyEmployeeId, setBusyEmployeeId] = useState<string | null>(null);
  const [editingEmployeeId, setEditingEmployeeId] = useState<string | null>(
    null,
  );
  const [emailDraft, setEmailDraft] = useState("");
  const [birthDateDraft, setBirthDateDraft] = useState("");
  const [departmentDraft, setDepartmentDraft] = useState("");
  const [departmentEditingEnabled, setDepartmentEditingEnabled] =
    useState(false);
  const [serviceLeaveEnabled, setServiceLeaveEnabled] = useState(false);
  const [detailsEditError, setDetailsEditError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [departmentFilter, setDepartmentFilter] = useState("all");
  const [statusFilter, setStatusFilter] =
    useState<EmployeeStatusFilter>("active");
  const [createForm, setCreateForm] = useState({
    aliases: "",
    birthDate: "",
    departmentCode: defaultDepartmentCode,
    displayName: "",
    email: "",
    specialty: "",
  });

  const selectedDepartmentCode = departments.some(
    (department) => department.code === createForm.departmentCode,
  )
    ? createForm.departmentCode
    : defaultDepartmentCode;

  const filteredEmployees = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("en");
    return [...employees]
      .filter((employee) => {
        if (statusFilter === "active" && !employee.isActive) return false;
        if (statusFilter === "archived" && employee.isActive) return false;
        if (
          departmentFilter !== "all" &&
          !employee.departmentCodes.includes(departmentFilter)
        ) {
          return false;
        }
        if (!query) return true;
        return [
          employee.displayName,
          employee.email ?? "",
          ...employee.departmentNames,
          employee.specialty ?? "",
          ...employee.aliases,
        ]
          .join(" ")
          .toLocaleLowerCase("en")
          .includes(query);
      })
      .sort((left, right) => {
        if (left.isActive !== right.isActive) return left.isActive ? -1 : 1;
        const departmentOrder = left.departmentNames
          .join(" / ")
          .localeCompare(right.departmentNames.join(" / "), "en");
        return departmentOrder !== 0
          ? departmentOrder
          : left.displayName.localeCompare(right.displayName, "en");
      });
  }, [departmentFilter, employees, search, statusFilter]);

  const activeCount = employees.filter((employee) => employee.isActive).length;
  const archivedCount = employees.length - activeCount;
  const creatingDoctor = selectedDepartmentCode === "doctors";

  async function loadEmployees(signal?: AbortSignal) {
    setLoading(true);
    setError(null);
    try {
      const response = await apiRequest<{
        data: {
          employees: DirectoryEmployee[];
          departmentEditingEnabled?: boolean;
          serviceLeaveEnabled?: boolean;
        };
      }>("/api/v1/employees", signal ? { signal } : undefined);
      setEmployees(response.data.employees);
      setServiceLeaveEnabled(response.data.serviceLeaveEnabled === true);
      setDepartmentEditingEnabled(
        response.data.departmentEditingEnabled === true,
      );
    } catch (loadError) {
      if (
        loadError instanceof DOMException &&
        loadError.name === "AbortError"
      ) {
        return;
      }
      setError(
        loadError instanceof Error
          ? loadError.message
          : "The employee directory could not be loaded.",
      );
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) void loadEmployees(controller.signal);
    });
    return () => controller.abort();
  }, []);

  function replaceEmployee(updated: DirectoryEmployee) {
    setEmployees((current) => upsertRosterEmployee(current, updated));
  }

  async function refreshCalendarAfterSave() {
    try {
      await onDirectoryChanged();
    } catch (refreshError) {
      setError(
        refreshError instanceof Error
          ? refreshError.message
          : "The directory was saved, but this calendar view could not be refreshed. Reload the page to see the latest roster.",
      );
    }
  }

  async function createEmployee(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validationError =
      validateEmployeeEmail(createForm.email) ??
      validateEmployeeBirthDate(createForm.birthDate);
    if (validationError) {
      setError(validationError);
      setSuccess(null);
      return;
    }
    setCreating(true);
    setError(null);
    setSuccess(null);

    let created: DirectoryEmployee | null = null;
    try {
      const response = await apiRequest<{
        data: { employee: DirectoryEmployee };
      }>("/api/v1/employees", {
        method: "POST",
        body: JSON.stringify({
          aliases: creatingDoctor ? parseAliases(createForm.aliases) : [],
          birthDate: createForm.birthDate || null,
          departmentCode: selectedDepartmentCode,
          displayName: createForm.displayName,
          email: createForm.email.trim(),
          specialty: creatingDoctor ? createForm.specialty.trim() : null,
        }),
      });
      created = response.data.employee;
      const restored = employees.some(
        (employee) => employee.id === response.data.employee.id,
      );
      setEmployees((current) =>
        upsertRosterEmployee(current, response.data.employee),
      );
      setCreateForm({
        aliases: "",
        birthDate: "",
        departmentCode: defaultDepartmentCode,
        displayName: "",
        email: "",
        specialty: "",
      });
      setSuccess(
        employeeCreateSuccessMessage(response.data.employee, restored),
      );
    } catch (createError) {
      setError(
        createError instanceof Error
          ? createError.message
          : "The employee could not be added.",
      );
    } finally {
      setCreating(false);
    }

    if (created) await refreshCalendarAfterSave();
  }

  function startEditingEmployeeDetails(employee: DirectoryEmployee) {
    setEditingEmployeeId(employee.id);
    setEmailDraft(employee.email ?? "");
    setBirthDateDraft(employee.birthDate ?? "");
    setDepartmentDraft(employee.departmentCode);
    setDetailsEditError(null);
    setError(null);
    setSuccess(null);
  }

  function cancelEditingEmployeeDetails() {
    setEditingEmployeeId(null);
    setEmailDraft("");
    setBirthDateDraft("");
    setDepartmentDraft("");
    setDetailsEditError(null);
  }

  async function saveEmployeeDetails(
    event: React.FormEvent<HTMLFormElement>,
    employee: DirectoryEmployee,
  ) {
    event.preventDefault();
    const nextEmail = emailDraft.trim();
    const validationError =
      validateEmployeeEmail(nextEmail) ??
      validateEmployeeBirthDate(birthDateDraft);
    if (validationError) {
      setDetailsEditError(validationError);
      return;
    }

    setBusyEmployeeId(employee.id);
    setDetailsEditError(null);
    setError(null);
    setSuccess(null);
    try {
      const response = await apiRequest<{
        data: { employee: DirectoryEmployee };
      }>(`/api/v1/employees/${encodeURIComponent(employee.id)}`, {
        method: "PATCH",
        body: JSON.stringify({
          birthDate: birthDateDraft || null,
          ...(departmentEditingEnabled &&
          departmentDraft !== employee.departmentCode
            ? { departmentCode: departmentDraft }
            : {}),
          email: nextEmail,
          version: employee.version,
        }),
      });
      replaceEmployee(response.data.employee);
      cancelEditingEmployeeDetails();
      setSuccess(
        `${response.data.employee.displayName}'s details were updated.`,
      );
      if (response.data.employee.departmentCode !== employee.departmentCode) {
        setDepartmentFilter("all");
        await refreshCalendarAfterSave();
      }
    } catch (updateError) {
      if (
        updateError instanceof ApiRequestError &&
        updateError.code === "VERSION_CONFLICT"
      ) {
        setDetailsEditError(
          "This employee was changed in another session. Refresh the roster and try again.",
        );
      } else {
        setDetailsEditError(
          updateError instanceof Error
            ? updateError.message
            : "The employee details could not be updated.",
        );
      }
    } finally {
      setBusyEmployeeId(null);
    }
  }

  async function changeEmployeeStatus(
    employee: DirectoryEmployee,
    nextActive: boolean,
  ) {
    if (
      !nextActive &&
      !window.confirm(
        `Remove ${employee.displayName} from the active roster? Their record will be safely archived, while leave history remains available.`,
      )
    ) {
      return;
    }

    setBusyEmployeeId(employee.id);
    setError(null);
    setSuccess(null);
    let updated: DirectoryEmployee | null = null;
    try {
      const response = await apiRequest<{
        data: { employee: DirectoryEmployee };
      }>(`/api/v1/employees/${encodeURIComponent(employee.id)}`, {
        method: nextActive ? "PATCH" : "DELETE",
        body: JSON.stringify(
          nextActive
            ? { isActive: true, version: employee.version }
            : { version: employee.version },
        ),
      });
      updated = response.data.employee;
      replaceEmployee(updated);
      setSuccess(
        `${updated.displayName} was ${nextActive ? "restored to" : "removed from"} the active roster.`,
      );
    } catch (updateError) {
      setError(
        updateError instanceof Error
          ? updateError.message
          : `The employee could not be ${nextActive ? "restored" : "archived"}.`,
      );
    } finally {
      setBusyEmployeeId(null);
    }

    if (updated) await refreshCalendarAfterSave();
  }

  if (loading) return <LoadingPanel label="Loading employee directory..." />;

  if (error && employees.length === 0) {
    return (
      <div className="settings-section director-admin-empty">
        <PanelNotice kind="error" message={error} />
        <button
          className="secondary-button"
          type="button"
          onClick={() => void loadEmployees()}
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="settings-section wide-section director-admin-section employees-settings-section">
      <div className="section-copy">
        <h3>Employee directory</h3>
        <p>
          Manage the live roster used for staffing totals and doctor schedule
          matching. Personal emails link form submissions and receive request
          confirmations. Archived employees keep their leave history.
        </p>
      </div>

      {error ? (
        <PanelNotice
          kind="error"
          message={error}
          onDismiss={() => setError(null)}
        />
      ) : null}
      {success ? (
        <PanelNotice
          kind="success"
          message={success}
          onDismiss={() => setSuccess(null)}
        />
      ) : null}

      <details className="employee-create-disclosure">
        <summary>
          <span className="employee-add-symbol" aria-hidden="true">
            +
          </span>
          <span>
            Add an employee
            <small>
              Create a roster entry with contact and department details.
            </small>
          </span>
        </summary>
        <form
          className="employee-create-card"
          onSubmit={(event) => void createEmployee(event)}
        >
          <div className="user-create-heading">
            <span className="user-create-icon" aria-hidden="true">
              +
            </span>
            <span>
              <strong>Add an employee</strong>
              <small>Changes are saved directly to the clinic database.</small>
            </span>
          </div>
          <div className="employee-create-grid">
            <label>
              <span>Full name</span>
              <input
                autoComplete="off"
                maxLength={200}
                required
                value={createForm.displayName}
                onChange={(event) =>
                  setCreateForm((current) => ({
                    ...current,
                    displayName: event.target.value,
                  }))
                }
              />
            </label>
            <label>
              <span>Department</span>
              <select
                disabled={departments.length === 0}
                required
                value={selectedDepartmentCode}
                onChange={(event) =>
                  setCreateForm((current) => ({
                    ...current,
                    departmentCode: event.target.value,
                  }))
                }
              >
                {departments.map((department) => (
                  <option key={department.code} value={department.code}>
                    {department.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="employee-email-field">
              <span>Personal email address</span>
              <input
                autoComplete="email"
                maxLength={254}
                required
                type="email"
                value={createForm.email}
                onChange={(event) =>
                  setCreateForm((current) => ({
                    ...current,
                    email: event.target.value,
                  }))
                }
              />
              <small>
                Required for form matching and request-received emails.
              </small>
            </label>
            <label>
              <span>Birthdate (optional)</span>
              <input
                max={currentRiyadhDate()}
                min="1900-01-01"
                type="date"
                value={createForm.birthDate}
                onChange={(event) =>
                  setCreateForm((current) => ({
                    ...current,
                    birthDate: event.target.value,
                  }))
                }
              />
              <small>A birthday greeting is emailed once each year.</small>
            </label>
            {creatingDoctor ? (
              <label>
                <span>Dental specialty</span>
                <input
                  maxLength={160}
                  required
                  value={createForm.specialty}
                  onChange={(event) =>
                    setCreateForm((current) => ({
                      ...current,
                      specialty: event.target.value,
                    }))
                  }
                />
              </label>
            ) : null}
            {creatingDoctor ? (
              <label className="employee-alias-field">
                <span>Name variants (optional)</span>
                <textarea
                  maxLength={1000}
                  placeholder="One per line or separated by commas, for example: Doctor Alpha"
                  rows={3}
                  value={createForm.aliases}
                  onChange={(event) =>
                    setCreateForm((current) => ({
                      ...current,
                      aliases: event.target.value,
                    }))
                  }
                />
                <small>
                  Variants help form submissions match the correct doctor.
                </small>
              </label>
            ) : null}
          </div>
          <div className="user-create-footer">
            <span>
              Doctors can be assigned weekly attendance from Doctor schedules.
            </span>
            <button
              className="primary-button"
              disabled={
                creating ||
                !selectedDepartmentCode ||
                !createForm.email.trim() ||
                (creatingDoctor && !createForm.specialty.trim())
              }
              type="submit"
            >
              {creating ? "Adding..." : "Add employee"}
            </button>
          </div>
        </form>
      </details>
      <div className="employee-directory-heading">
        <span>
          <strong>Clinic roster</strong>
          <small>
            {activeCount} active / {archivedCount} archived
          </small>
        </span>
        <button
          className="secondary-button"
          type="button"
          onClick={() => void loadEmployees()}
        >
          Refresh
        </button>
      </div>

      {canExport ? (
        <section
          className="employee-export-panel"
          aria-label="Export employees"
        >
          <div>
            <strong>Export employees</strong>
            <p>
              Download a formatted Excel workbook for selected employees or the
              entire registry, with their leave and excuse request history.
            </p>
          </div>
          <div className="employee-export-panel-actions">
            <EmployeeRegistryExport employeeIds={[...selectedEmployeeIds]} />
            <EmployeeRegistryExport
              employeeIds={employees.map((employee) => employee.id)}
              all
            />
          </div>
        </section>
      ) : null}

      <div className="employee-directory-filters">
        <label className="employee-search-control">
          <span className="sr-only">Search employees</span>
          <input
            placeholder="Search name, email, department, specialty, or alias..."
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <label>
          <span className="sr-only">Filter by department</span>
          <select
            aria-label="Filter employees by department"
            value={departmentFilter}
            onChange={(event) => setDepartmentFilter(event.target.value)}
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
          <span className="sr-only">Filter by roster status</span>
          <select
            aria-label="Filter employees by roster status"
            value={statusFilter}
            onChange={(event) =>
              setStatusFilter(event.target.value as EmployeeStatusFilter)
            }
          >
            <option value="active">Active employees</option>
            <option value="archived">Removed employees</option>
            <option value="all">All employees</option>
          </select>
        </label>
      </div>

      <div className="employee-directory-list">
        {canExport && filteredEmployees.length > 0 ? (
          <div className="employee-export-toolbar">
            <label>
              <input
                type="checkbox"
                checked={filteredEmployees.every((employee) =>
                  selectedEmployeeIds.has(employee.id),
                )}
                onChange={(event) =>
                  setSelectedEmployeeIds((current) => {
                    const next = new Set(current);
                    for (const employee of filteredEmployees) {
                      if (event.target.checked) next.add(employee.id);
                      else next.delete(employee.id);
                    }
                    return next;
                  })
                }
              />{" "}
              Select all {filteredEmployees.length} shown
            </label>
            <EmployeeRegistryExport employeeIds={[...selectedEmployeeIds]} />
          </div>
        ) : null}
        {filteredEmployees.length === 0 ? (
          <div className="employee-directory-empty">
            <strong>No employees match these filters</strong>
            <p>Try another search, department, or roster status.</p>
          </div>
        ) : (
          filteredEmployees.map((employee) => {
            const busy = busyEmployeeId === employee.id;
            const editingDetails = editingEmployeeId === employee.id;
            const visibleAliases = employee.aliases.filter(
              (alias) =>
                !/[\u0600-\u06ff]/u.test(alias) &&
                alias.trim().toLowerCase() !==
                  employee.displayName.trim().toLowerCase(),
            );
            return (
              <article
                className={`employee-directory-row${employee.isActive ? "" : " inactive"}`}
                key={employee.id}
              >
                {canExport ? (
                  <label className="employee-export-select">
                    <span className="sr-only">
                      Select {employee.displayName} for export
                    </span>
                    <input
                      type="checkbox"
                      checked={selectedEmployeeIds.has(employee.id)}
                      onChange={(event) =>
                        setSelectedEmployeeIds((current) => {
                          const next = new Set(current);
                          if (event.target.checked) next.add(employee.id);
                          else next.delete(employee.id);
                          return next;
                        })
                      }
                    />
                  </label>
                ) : null}
                <span className="user-account-avatar" aria-hidden="true">
                  {userInitials(employee.displayName) || "E"}
                </span>
                <span className="employee-directory-identity">
                  <span>
                    <strong>{employee.displayName}</strong>
                    <em>{employee.departmentNames.join(" · ")}</em>
                    {!employee.isActive ? (
                      <em className="inactive">Removed</em>
                    ) : null}
                  </span>
                  <small>
                    {employee.email ?? "No email saved"}
                    {employee.specialty ? ` / ${employee.specialty}` : ""}
                  </small>
                  <small>
                    {employee.birthDate
                      ? `Birthday: ${formatBirthday(employee.birthDate)}`
                      : "No birthday saved"}
                  </small>
                  {visibleAliases.length > 0 ? (
                    <span className="employee-aliases">
                      {visibleAliases.slice(0, 6).map((alias) => (
                        <i key={alias}>{alias}</i>
                      ))}
                      {visibleAliases.length > 6 ? (
                        <i>+{visibleAliases.length - 6} more</i>
                      ) : null}
                    </span>
                  ) : null}
                </span>
                <div className="employee-directory-actions">
                  {canExport ? (
                    <EmployeeExportButton
                      employeeId={employee.id}
                      employeeName={employee.displayName}
                    />
                  ) : null}
                  <button
                    className="edit-email"
                    disabled={busy}
                    type="button"
                    onClick={() => {
                      if (editingDetails) cancelEditingEmployeeDetails();
                      else startEditingEmployeeDetails(employee);
                    }}
                  >
                    {editingDetails ? "Cancel" : "Edit details"}
                  </button>
                  <button
                    className={employee.isActive ? "danger" : "activate"}
                    disabled={busy}
                    type="button"
                    onClick={() =>
                      void changeEmployeeStatus(employee, !employee.isActive)
                    }
                  >
                    {employee.isActive ? "Remove" : "Restore"}
                  </button>
                </div>
                {editingDetails ? (
                  <form
                    className={`employee-email-editor${departmentEditingEnabled ? " employee-department-editor" : ""}`}
                    onSubmit={(event) =>
                      void saveEmployeeDetails(event, employee)
                    }
                  >
                    {departmentEditingEnabled ? (
                      <label>
                        <span>Department for {employee.displayName}</span>
                        <select
                          value={departmentDraft}
                          disabled={
                            busy ||
                            Boolean(employee.doctorCode) ||
                            employee.departmentCodes.includes("doctors")
                          }
                          aria-describedby={`employee-department-help-${employee.id}`}
                          onChange={(event) => {
                            setDepartmentDraft(event.target.value);
                            if (detailsEditError) setDetailsEditError(null);
                          }}
                        >
                          {!departments.some(
                            (d) => d.code === employee.departmentCode,
                          ) ? (
                            <option value={employee.departmentCode}>
                              {employee.departmentName}
                            </option>
                          ) : null}
                          {departments.map((department) => (
                            <option
                              key={department.code}
                              value={department.code}
                              disabled={
                                department.code === "doctors" &&
                                employee.departmentCode !== "doctors"
                              }
                            >
                              {department.name}
                            </option>
                          ))}
                        </select>
                        <small id={`employee-department-help-${employee.id}`}>
                          {employee.doctorCode ||
                          employee.departmentCodes.includes("doctors")
                            ? "Doctor transfers require a separate schedule review."
                            : "Changes the primary department for new requests. Existing requests and balances are kept; other department memberships stay in place."}
                        </small>
                      </label>
                    ) : null}
                    <label>
                      <span>Personal email for {employee.displayName}</span>
                      <input
                        aria-describedby={`employee-email-help-${employee.id}`}
                        aria-invalid={detailsEditError ? "true" : undefined}
                        autoComplete="email"
                        autoFocus
                        disabled={busy}
                        maxLength={254}
                        required
                        type="email"
                        value={emailDraft}
                        onChange={(event) => {
                          setEmailDraft(event.target.value);
                          if (detailsEditError) setDetailsEditError(null);
                        }}
                      />
                    </label>
                    <label>
                      <span>Birthdate for {employee.displayName}</span>
                      <input
                        disabled={busy}
                        max={currentRiyadhDate()}
                        min="1900-01-01"
                        type="date"
                        value={birthDateDraft}
                        onChange={(event) => {
                          setBirthDateDraft(event.target.value);
                          if (detailsEditError) setDetailsEditError(null);
                        }}
                      />
                      <small
                        className={detailsEditError ? "error" : undefined}
                        id={`employee-email-help-${employee.id}`}
                        role={detailsEditError ? "alert" : undefined}
                      >
                        {detailsEditError ??
                          "The birth year and age are never included in birthday emails."}
                      </small>
                    </label>
                    <button
                      className="primary-button"
                      disabled={busy || !emailDraft.trim()}
                      type="submit"
                    >
                      {busy ? "Saving..." : "Save details"}
                    </button>
                    {serviceLeaveEnabled ? (
                      <a
                        href={`/annual-leave?employee=${encodeURIComponent(employee.id)}`}
                      >
                        Employment dates, contract &amp; leave balance
                      </a>
                    ) : null}
                  </form>
                ) : null}
              </article>
            );
          })
        )}
      </div>

      <div className="employee-directory-note">
        <strong>Database-backed roster</strong>
        <p>
          Additions, detail updates, archives, and restores take effect
          immediately. Department team sizes are calculated from active
          employees and cannot be edited separately.
        </p>
      </div>
    </div>
  );
}

function currentRiyadhYear(): number {
  return Number(
    new Intl.DateTimeFormat("en", {
      timeZone: "Asia/Riyadh",
      year: "numeric",
    }).format(new Date()),
  );
}

function signedDays(days: number): string {
  return `${days > 0 ? "+" : ""}${days} ${Math.abs(days) === 1 ? "day" : "days"}`;
}

function annualBalanceStatus(
  balance: AnnualLeaveBalanceSummary,
): "available" | "low" | "exhausted" {
  if (balance.availableDays <= 0) return "exhausted";
  return balance.availableDays <= 5 ? "low" : "available";
}

function annualLedgerLabel(entry: AnnualLeaveLedgerEntry): string {
  if (entry.entryType === "request_debit") return "Approved annual leave";
  if (entry.entryType === "request_credit") return "Cancelled leave restored";
  return "Manual adjustment";
}

const BALANCE_PAGE_SIZE = 10;

export function AnnualLeaveSettingsPanel({
  canAdjust,
  departments,
  readOnlyRole = "manager",
  active = true,
  onChange,
}: {
  canAdjust: boolean;
  departments: DepartmentOption[];
  readOnlyRole?: "hr_manager" | "manager" | "viewer";
  active?: boolean;
  onChange?: () => void;
}) {
  const [year, setYear] = useState(currentRiyadhYear);
  const [balances, setBalances] = useState<AnnualLeaveBalanceSummary[]>([]);
  const [detail, setDetail] = useState<AnnualLeaveEmployeeDetail | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [adjusting, setAdjusting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [departmentFilter, setDepartmentFilter] = useState("all");
  const [statusFilter, setStatusFilter] =
    useState<AnnualBalanceStatusFilter>("active");
  const [balancePage, setBalancePage] = useState(1);
  const [daysDelta, setDaysDelta] = useState("");
  const [adjustmentNote, setAdjustmentNote] = useState("");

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
          annualBalanceStatus(balance) !== statusFilter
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
        if (left.availableDays !== right.availableDays) {
          return left.availableDays - right.availableDays;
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
          entitlement: summary.entitlement + balance.entitlementDays,
          used: summary.used + balance.usedDays,
          pending: summary.pending + balance.pendingDays,
          available: summary.available + balance.availableDays,
        }),
        { entitlement: 0, used: 0, pending: 0, available: 0 },
      ),
    [balances],
  );

  const loadBalances = useCallback(
    async (nextYear: number, signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const response = await apiRequest<{
          data: { balances: AnnualLeaveBalanceSummary[] };
        }>(
          `/api/v1/annual-leave/balances?year=${encodeURIComponent(nextYear)}`,
          signal ? { signal } : undefined,
        );
        if (signal?.aborted) return;
        setBalances(response.data.balances);
        setBalancePage(1);
        setDetailOpen(false);
        setDetail((current) =>
          current?.balance.year === nextYear ? current : null,
        );
      } catch (loadError) {
        if (
          loadError instanceof DOMException &&
          loadError.name === "AbortError"
        ) {
          return;
        }
        setError(
          loadError instanceof Error
            ? loadError.message
            : "Annual leave balances could not be loaded.",
        );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted)
        void loadBalances(year, controller.signal);
    });
    return () => controller.abort();
  }, [loadBalances, year, active]);

  async function loadDetail(employeeId: string) {
    setDetailOpen(true);
    setDetailLoading(true);
    setError(null);
    setSuccess(null);
    try {
      const response = await apiRequest<{
        data: { detail: AnnualLeaveEmployeeDetail };
      }>(
        `/api/v1/annual-leave/balances/${encodeURIComponent(employeeId)}?year=${encodeURIComponent(year)}`,
      );
      setDetail(response.data.detail);
      setDaysDelta("");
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

  async function submitAdjustment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canAdjust || !detail || adjusting) return;
    const parsedDays = Number(daysDelta);
    if (!Number.isInteger(parsedDays) || parsedDays === 0) {
      setError("Enter a whole number other than zero for the adjustment.");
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
        data: { detail: AnnualLeaveEmployeeDetail };
      }>(
        `/api/v1/annual-leave/balances/${encodeURIComponent(detail.balance.employeeId)}/adjustments`,
        {
          method: "POST",
          body: JSON.stringify({
            daysDelta: parsedDays,
            note: adjustmentNote.trim(),
            version: detail.balance.version,
            year,
          }),
        },
      );
      setDetail(response.data.detail);
      setDaysDelta("");
      setAdjustmentNote("");
      setSuccess(
        `${signedDays(parsedDays)} recorded for ${response.data.detail.balance.employeeName}.`,
      );
      onChange?.();
      await loadBalances(year);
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
    <div className="settings-section wide-section director-admin-section annual-leave-settings-section">
      <div className="section-copy annual-leave-heading">
        <div>
          <h3>Annual leave balances</h3>
          <p>
            Every employee receives 21 days. Approved annual leave is deducted
            automatically; pending requests are shown separately.
          </p>
          {!canAdjust ? (
            <span className="annual-read-only-badge">
              Read-only{" "}
              {readOnlyRole === "viewer"
                ? "Viewer"
                : readOnlyRole === "hr_manager"
                  ? "HR Manager"
                  : "Direct Supervisor"}{" "}
              access
            </span>
          ) : null}
        </div>
        <label>
          <span>Leave year</span>
          <input
            aria-label="Annual leave year"
            max={9999}
            min={2000}
            onChange={(event) => {
              setYear(Number(event.target.value));
              setBalancePage(1);
            }}
            type="number"
            value={year}
          />
        </label>
      </div>

      {error ? (
        <PanelNotice
          kind="error"
          message={error}
          onDismiss={() => setError(null)}
        />
      ) : null}
      {success ? (
        <PanelNotice
          kind="success"
          message={success}
          onDismiss={() => setSuccess(null)}
        />
      ) : null}

      <div className="annual-balance-overview" aria-label="Balance totals">
        <article>
          <small>Employees</small>
          <strong>{balances.length}</strong>
        </article>
        <article>
          <small>Entitlement</small>
          <strong>{totals.entitlement}</strong>
          <span>days</span>
        </article>
        <article>
          <small>Approved used</small>
          <strong>{totals.used}</strong>
          <span>days</span>
        </article>
        <article>
          <small>Pending</small>
          <strong>{totals.pending}</strong>
          <span>days</span>
        </article>
        <article>
          <small>Available</small>
          <strong>{totals.available}</strong>
          <span>days</span>
        </article>
      </div>

      <div className="annual-balance-filters">
        <label className="employee-search-control">
          <span className="sr-only">Search annual leave balances</span>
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
              setStatusFilter(event.target.value as AnnualBalanceStatusFilter);
              setBalancePage(1);
            }}
            value={statusFilter}
          >
            <option value="active">Active employees</option>
            <option value="archived">Archived employees</option>
            <option value="low">Low balance (1-5 days)</option>
            <option value="exhausted">No available balance</option>
            <option value="all">All balances</option>
          </select>
        </label>
        <button
          className="secondary-button"
          disabled={loading}
          onClick={() => void loadBalances(year)}
          type="button"
        >
          {loading ? "Refreshing..." : "Refresh"}
        </button>
      </div>

      <div className="annual-balance-workspace">
        <div className="annual-balance-list" aria-busy={loading}>
          <div className="annual-balance-list-head">
            <span>Employee</span>
            <span>Entitlement</span>
            <span>Used</span>
            <span>Pending</span>
            <span>Available</span>
          </div>
          {loading && balances.length === 0 ? (
            <LoadingPanel label="Loading annual leave balances..." />
          ) : filteredBalances.length === 0 ? (
            <div className="employee-directory-empty">
              <strong>No balances match these filters</strong>
              <p>Try another year, employee, department, or status.</p>
            </div>
          ) : (
            pagedBalances.map((balance) => {
              const status = annualBalanceStatus(balance);
              const selected =
                detail?.balance.employeeId === balance.employeeId;
              const progress =
                balance.entitlementDays + balance.adjustmentDays > 0
                  ? Math.max(
                      0,
                      Math.min(
                        100,
                        (balance.availableDays /
                          (balance.entitlementDays + balance.adjustmentDays)) *
                          100,
                      ),
                    )
                  : 0;
              return (
                <button
                  className={`annual-balance-row ${status}${selected ? " selected" : ""}`}
                  key={`${balance.employeeId}:${balance.year}`}
                  onClick={() => void loadDetail(balance.employeeId)}
                  type="button"
                >
                  <span>
                    <strong>{balance.employeeName}</strong>
                    <small>
                      {balance.departmentName}
                      {!balance.isActive ? " · Archived" : ""}
                    </small>
                    <i aria-hidden="true">
                      <b style={{ width: `${progress}%` }} />
                    </i>
                  </span>
                  <b>{balance.entitlementDays}</b>
                  <b>{balance.usedDays}</b>
                  <b>{balance.pendingDays}</b>
                  <strong>{balance.availableDays}</strong>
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
                  className={`annual-balance-status ${annualBalanceStatus(detail.balance)}`}
                >
                  {detail.balance.availableDays} available
                </span>
              </header>

              <dl className="annual-balance-breakdown">
                <div>
                  <dt>Base entitlement</dt>
                  <dd>{detail.balance.entitlementDays}</dd>
                </div>
                <div>
                  <dt>Adjustments</dt>
                  <dd>{signedDays(detail.balance.adjustmentDays)}</dd>
                </div>
                <div>
                  <dt>Approved used</dt>
                  <dd>{detail.balance.usedDays}</dd>
                </div>
                <div>
                  <dt>Pending requests</dt>
                  <dd>{detail.balance.pendingDays}</dd>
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
                      Use a positive number to add days or a negative number to
                      remove days. Every change is audited.
                    </small>
                  </div>
                  <label>
                    <span>Days</span>
                    <input
                      max={366}
                      min={-366}
                      onChange={(event) => setDaysDelta(event.target.value)}
                      placeholder="+2 or -1"
                      required
                      step={1}
                      type="number"
                      value={daysDelta}
                    />
                  </label>
                  <label>
                    <span>Reason for adjustment</span>
                    <textarea
                      maxLength={1000}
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
                      !daysDelta ||
                      Number(daysDelta) === 0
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
                    {readOnlyRole === "viewer"
                      ? "Viewers"
                      : readOnlyRole === "hr_manager"
                        ? "HR Managers"
                        : "Direct Supervisors"}{" "}
                    can review entitlement, approved usage, pending demand, and
                    history. Only a Medical Director can record an adjustment.
                  </p>
                </div>
              )}

              <section className="annual-ledger">
                <div>
                  <strong>Balance history</strong>
                  <small>{detail.ledger.length} audited entries</small>
                </div>
                {detail.ledger.length === 0 ? (
                  <p>No balance transactions have been recorded for {year}.</p>
                ) : (
                  <ol>
                    {detail.ledger.map((entry) => (
                      <li key={entry.id}>
                        <span
                          className={entry.daysDelta >= 0 ? "credit" : "debit"}
                        >
                          {signedDays(entry.daysDelta)}
                        </span>
                        <div>
                          <strong>{annualLedgerLabel(entry)}</strong>
                          <small>
                            {formatDateTime(entry.createdAt)} ·{" "}
                            {entry.actorName ?? "System"}
                          </small>
                          {entry.note ? <p>{entry.note}</p> : null}
                          {entry.leaveRequestId && canAdjust ? (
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
                Review their yearly balance, pending days, and audit history.
              </p>
            </div>
          )}
        </aside>
      </div>

      <div className="employee-directory-note">
        <strong>How deductions work</strong>
        <p>
          Friday is excluded for the clinic workweek. Doctors are charged only
          for persisted attendance days. Pending requests show projected demand;
          only a final approval creates a deduction. Cancellation restores it.
        </p>
      </div>
    </div>
  );
}

function TemporaryCredentialCard({
  credential,
  onDismiss,
}: {
  credential: TemporaryCredential;
  onDismiss: () => void;
}) {
  const [copied, setCopied] = useState(false);

  async function copyPassword() {
    try {
      await navigator.clipboard.writeText(credential.password);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="temporary-credential-card" role="status">
      <div>
        <strong>
          {credential.kind === "created"
            ? `${credential.displayName}'s account is ready`
            : `${credential.displayName}'s password was reset`}
        </strong>
        <p>
          Share this temporary password securely. It will not be shown again
          after you close this message.
        </p>
      </div>
      <dl>
        <div>
          <dt>Email</dt>
          <dd>{credential.email}</dd>
        </div>
        <div>
          <dt>Temporary password</dt>
          <dd>
            <code>{credential.password}</code>
            <button type="button" onClick={() => void copyPassword()}>
              {copied ? "Copied" : "Copy"}
            </button>
          </dd>
        </div>
      </dl>
      <button
        className="temporary-credential-dismiss"
        type="button"
        onClick={onDismiss}
      >
        I have saved it
      </button>
    </div>
  );
}

function UsersSettingsPanel({ currentUser }: { currentUser: AuthUser }) {
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyUserId, setBusyUserId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [userNotices, setUserNotices] = useState<
    Record<string, { kind: "error" | "success"; message: string }>
  >({});
  const [credential, setCredential] = useState<TemporaryCredential | null>(
    null,
  );
  const [resetUserId, setResetUserId] = useState<string | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [createForm, setCreateForm] = useState({
    displayName: "",
    email: "",
    role: "viewer" as UserRole,
    password: "",
  });

  const sortedUsers = useMemo(
    () =>
      [...users].sort((left, right) => {
        if (left.isActive !== right.isActive) return left.isActive ? -1 : 1;
        if (left.role !== right.role) {
          const rank: Record<UserRole, number> = {
            director: 0,
            hr_manager: 1,
            manager: 2,
            viewer: 3,
          };
          return rank[left.role] - rank[right.role];
        }
        return left.displayName.localeCompare(right.displayName);
      }),
    [users],
  );

  async function loadUsers(signal?: AbortSignal) {
    setLoading(true);
    setError(null);
    try {
      const response = await apiRequest<{ data: { users: AuthUser[] } }>(
        "/api/v1/users",
        signal ? { signal } : undefined,
      );
      setUsers(response.data.users);
    } catch (loadError) {
      if (
        loadError instanceof DOMException &&
        loadError.name === "AbortError"
      ) {
        return;
      }
      setError(
        loadError instanceof Error
          ? loadError.message
          : "User accounts could not be loaded.",
      );
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) void loadUsers(controller.signal);
    });
    return () => controller.abort();
  }, []);

  function replaceUser(updated: AuthUser) {
    setUsers((current) =>
      current.map((user) => (user.id === updated.id ? updated : user)),
    );
  }

  function setUserNotice(
    userId: string,
    notice: { kind: "error" | "success"; message: string } | null,
  ) {
    setUserNotices((current) => {
      if (notice) return { ...current, [userId]: notice };
      const next = { ...current };
      delete next[userId];
      return next;
    });
  }

  async function createUser(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreating(true);
    setError(null);
    setCredential(null);
    try {
      const response = await apiRequest<{ data: { user: AuthUser } }>(
        "/api/v1/users",
        { method: "POST", body: JSON.stringify(createForm) },
      );
      setUsers((current) => [...current, response.data.user]);
      setCredential({
        displayName: response.data.user.displayName,
        email: response.data.user.email,
        password: createForm.password,
        kind: "created",
      });
      setCreateForm({
        displayName: "",
        email: "",
        role: "viewer",
        password: "",
      });
    } catch (createError) {
      setError(
        createError instanceof Error
          ? createError.message
          : "The account could not be created.",
      );
    } finally {
      setCreating(false);
    }
  }

  async function updateUser(
    user: AuthUser,
    changes: Partial<AuthUser>,
    message: string,
  ) {
    setBusyUserId(user.id);
    setUserNotice(user.id, null);
    let unassignDepartments = false;
    try {
      for (;;) {
        try {
          const response = await apiRequest<{ data: { user: AuthUser } }>(
            `/api/v1/users/${encodeURIComponent(user.id)}`,
            {
              method: "PATCH",
              body: JSON.stringify(
                buildUserUpdateRequestBody(changes, unassignDepartments),
              ),
            },
          );
          replaceUser(response.data.user);
          setUserNotice(user.id, {
            kind: "success",
            message: unassignDepartments
              ? `${message} Their fallback department assignments were removed.`
              : message,
          });
          if (
            user.id === currentUser.id &&
            (!response.data.user.isActive ||
              response.data.user.role !== currentUser.role)
          ) {
            // A full navigation clears cached private data after the session changes.
            // eslint-disable-next-line @next/next/no-location-assign-relative-destination
            window.location.assign("/login");
          }
          break;
        } catch (updateError) {
          if (
            !unassignDepartments &&
            updateError instanceof ApiRequestError &&
            updateError.code === "MANAGER_HAS_DEPARTMENTS" &&
            window.confirm(
              `${updateError.message}\n\nRemove those fallback department assignments and continue? Existing pending requests keep their saved supervisor and will be flagged when that supervisor is unavailable.`,
            )
          ) {
            unassignDepartments = true;
            continue;
          }
          throw updateError;
        }
      }
    } catch (updateError) {
      setUserNotice(user.id, {
        kind: "error",
        message:
          updateError instanceof Error
            ? updateError.message
            : "The account could not be updated.",
      });
    } finally {
      setBusyUserId(null);
    }
  }

  async function submitPasswordReset(user: AuthUser) {
    if (resetPassword.length < 12) {
      setError("Temporary passwords must contain at least 12 characters.");
      return;
    }
    setBusyUserId(user.id);
    setError(null);
    setCredential(null);
    try {
      const response = await apiRequest<{ data: { user: AuthUser } }>(
        `/api/v1/users/${encodeURIComponent(user.id)}/reset-password`,
        { method: "POST", body: JSON.stringify({ password: resetPassword }) },
      );
      replaceUser(response.data.user);
      setCredential({
        displayName: response.data.user.displayName,
        email: response.data.user.email,
        password: resetPassword,
        kind: "reset",
      });
      setResetPassword("");
      setResetUserId(null);
    } catch (resetError) {
      setError(
        resetError instanceof Error
          ? resetError.message
          : "The password could not be reset.",
      );
    } finally {
      setBusyUserId(null);
    }
  }

  async function revokeSessions(user: AuthUser) {
    if (
      !window.confirm(`Sign ${user.displayName} out of every active session?`)
    ) {
      return;
    }
    setBusyUserId(user.id);
    setUserNotice(user.id, null);
    try {
      const response = await apiRequest<{
        data: { revokedCurrentSession: boolean; revokedSessions: number };
      }>(`/api/v1/users/${encodeURIComponent(user.id)}/revoke-sessions`, {
        method: "POST",
        body: "{}",
      });
      setUserNotice(user.id, {
        kind: "success",
        message:
          response.data.revokedSessions === 0
            ? `${user.displayName} had no active sessions. The account is already signed out everywhere.`
            : response.data.revokedSessions === 1
              ? `Revoked 1 session for ${user.displayName}.`
              : `Revoked ${response.data.revokedSessions} sessions for ${user.displayName}.`,
      });
      if (response.data.revokedCurrentSession) {
        // A full navigation clears cached private data after the session changes.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.assign("/login");
      }
    } catch (revokeError) {
      setUserNotice(user.id, {
        kind: "error",
        message:
          revokeError instanceof Error
            ? revokeError.message
            : "Sessions could not be revoked.",
      });
    } finally {
      setBusyUserId(null);
    }
  }

  if (loading) return <LoadingPanel label="Loading user accounts…" />;

  if (error && users.length === 0) {
    return (
      <div className="settings-section director-admin-empty">
        <PanelNotice kind="error" message={error} />
        <button
          className="secondary-button"
          type="button"
          onClick={() => void loadUsers()}
        >
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="settings-section wide-section director-admin-section users-settings-section">
      <div className="section-copy">
        <h3>User accounts</h3>
        <p>
          Create individual accounts and control who can view, review, or
          administer leave requests.
        </p>
      </div>

      {error ? (
        <PanelNotice
          kind="error"
          message={error}
          onDismiss={() => setError(null)}
        />
      ) : null}
      {credential ? (
        <TemporaryCredentialCard
          credential={credential}
          onDismiss={() => setCredential(null)}
        />
      ) : null}

      <form
        className="user-create-card"
        onSubmit={(event) => void createUser(event)}
      >
        <div className="user-create-heading">
          <span className="user-create-icon" aria-hidden="true">
            +
          </span>
          <span>
            <strong>Create an account</strong>
            <small>The user must choose a new password at first sign-in.</small>
          </span>
        </div>
        <div className="user-create-grid">
          <label>
            <span>Full name</span>
            <input
              autoComplete="off"
              maxLength={200}
              required
              value={createForm.displayName}
              onChange={(event) =>
                setCreateForm((current) => ({
                  ...current,
                  displayName: event.target.value,
                }))
              }
            />
          </label>
          <label>
            <span>Email address</span>
            <input
              autoComplete="off"
              maxLength={254}
              required
              type="email"
              value={createForm.email}
              onChange={(event) =>
                setCreateForm((current) => ({
                  ...current,
                  email: event.target.value,
                }))
              }
            />
          </label>
          <label>
            <span>Role</span>
            <select
              value={createForm.role}
              onChange={(event) =>
                setCreateForm((current) => ({
                  ...current,
                  role: event.target.value as UserRole,
                }))
              }
            >
              {roleOptions.map((role) => (
                <option key={role.value} value={role.value}>
                  {role.label}
                </option>
              ))}
            </select>
          </label>
          <label className="user-password-control">
            <span>Temporary password</span>
            <span>
              <input
                autoComplete="new-password"
                minLength={12}
                required
                type="text"
                value={createForm.password}
                onChange={(event) =>
                  setCreateForm((current) => ({
                    ...current,
                    password: event.target.value,
                  }))
                }
              />
              <button
                type="button"
                onClick={() =>
                  setCreateForm((current) => ({
                    ...current,
                    password: generateTemporaryPassword(),
                  }))
                }
              >
                Generate
              </button>
            </span>
          </label>
        </div>
        <div className="user-create-footer">
          <span>
            Minimum 12 characters. Share temporary passwords securely.
          </span>
          <button className="primary-button" disabled={creating} type="submit">
            {creating ? "Creating…" : "Create account"}
          </button>
        </div>
      </form>

      <div className="user-list-heading">
        <span>
          <strong>Team access</strong>
          <small>
            {users.length} {users.length === 1 ? "account" : "accounts"}
          </small>
        </span>
        <button
          className="secondary-button"
          type="button"
          onClick={() => void loadUsers()}
        >
          Refresh
        </button>
      </div>

      <div className="user-account-list">
        {sortedUsers.map((user) => {
          const busy = busyUserId === user.id;
          const isCurrentUser = user.id === currentUser.id;
          const resetting = resetUserId === user.id;
          const userNotice = userNotices[user.id];
          return (
            <article
              className={`user-account-row${user.isActive ? "" : " inactive"}`}
              key={user.id}
            >
              <div className="user-account-main">
                <span className="user-account-avatar" aria-hidden="true">
                  {userInitials(user.displayName) || "U"}
                </span>
                <span className="user-account-identity">
                  <span>
                    <strong>{user.displayName}</strong>
                    {isCurrentUser ? <em>You</em> : null}
                    {!user.isActive ? (
                      <em className="inactive">Inactive</em>
                    ) : null}
                    {user.mustChangePassword ? (
                      <em className="password">Password change due</em>
                    ) : null}
                  </span>
                  <small>{user.email}</small>
                </span>
                <label className="user-role-select">
                  <span className="sr-only">Role for {user.displayName}</span>
                  <select
                    aria-label={`Role for ${user.displayName}`}
                    disabled={busy || !user.isActive}
                    value={user.role}
                    onChange={(event) => {
                      const role = event.target.value as UserRole;
                      void updateUser(
                        user,
                        { role },
                        `${user.displayName} is now a ${roleLabel(role)}.`,
                      );
                    }}
                  >
                    {roleOptions.map((role) => (
                      <option key={role.value} value={role.value}>
                        {role.label}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="user-account-buttons">
                  <button
                    disabled={busy}
                    type="button"
                    onClick={() => {
                      setResetUserId(resetting ? null : user.id);
                      setResetPassword("");
                    }}
                  >
                    Reset password
                  </button>
                  <button
                    disabled={busy}
                    type="button"
                    onClick={() => void revokeSessions(user)}
                  >
                    Revoke sessions
                  </button>
                  <button
                    className={user.isActive ? "danger" : "activate"}
                    disabled={busy}
                    type="button"
                    onClick={() => {
                      if (
                        user.isActive &&
                        !window.confirm(
                          `Deactivate ${user.displayName}? They will be signed out immediately.`,
                        )
                      )
                        return;
                      void updateUser(
                        user,
                        { isActive: !user.isActive },
                        `${user.displayName} was ${user.isActive ? "deactivated" : "reactivated"}.`,
                      );
                    }}
                  >
                    {user.isActive ? "Deactivate" : "Reactivate"}
                  </button>
                </div>
              </div>

              {userNotice ? (
                <PanelNotice
                  kind={userNotice.kind}
                  message={userNotice.message}
                  onDismiss={() => setUserNotice(user.id, null)}
                />
              ) : null}

              {resetting ? (
                <div className="user-reset-row">
                  <label>
                    <span>New temporary password for {user.displayName}</span>
                    <span>
                      <input
                        autoComplete="new-password"
                        autoFocus
                        minLength={12}
                        type="text"
                        value={resetPassword}
                        onChange={(event) =>
                          setResetPassword(event.target.value)
                        }
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setResetPassword(generateTemporaryPassword())
                        }
                      >
                        Generate
                      </button>
                    </span>
                  </label>
                  <button
                    className="secondary-button"
                    disabled={busy}
                    type="button"
                    onClick={() => {
                      setResetUserId(null);
                      setResetPassword("");
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    className="primary-button"
                    disabled={busy || resetPassword.length < 12}
                    type="button"
                    onClick={() => void submitPasswordReset(user)}
                  >
                    {busy ? "Resetting…" : "Reset password"}
                  </button>
                </div>
              ) : null}
            </article>
          );
        })}
      </div>

      <div className="user-role-guide">
        <span>
          <strong>Viewer</strong>
          <small>Calendar and read-only employee balance workspaces</small>
        </span>
        <span>
          <strong>Direct Supervisor</strong>
          <small>Confirms department coverage at the first review stage</small>
        </span>
        <span>
          <strong>HR Manager</strong>
          <small>Verifies leave and excuse balances before final review</small>
        </span>
        <span>
          <strong>Medical Director</strong>
          <small>Full approvals, settings, and account administration</small>
        </span>
      </div>
    </div>
  );
}

export function DirectorSettingsPanels({
  activeTab,
  currentUser,
  departments,
  onDirectoryChanged,
  onSelectTab,
}: DirectorSettingsPanelsProps) {
  switch (activeTab) {
    case "employees":
      return (
        <EmployeesSettingsPanel
          departments={departments}
          onDirectoryChanged={onDirectoryChanged}
          canExport={
            currentUser.role === "director" || currentUser.role === "hr_manager"
          }
        />
      );
    case "workflow":
      return <WorkflowSettingsPanel onSelectTab={onSelectTab} />;
    case "users":
      return <UsersSettingsPanel currentUser={currentUser} />;
  }
}
