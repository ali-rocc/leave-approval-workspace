"use client";
import { useEffect, useState } from "react";
import { UiIcon } from "@/app/_components/secure-shell";
import {
  addDays,
  anniversary,
  type ServiceSetup,
} from "@/lib/domain/service-leave";
import type { serviceDetail } from "@/lib/database/service-leave-repository";

type Detail = Awaited<ReturnType<typeof serviceDetail>>;
type Employee = {
  id: string;
  name: string;
  active: boolean;
  department: string;
  commencement: string | null;
  carryover_due: boolean;
  reminder_due: boolean;
};
type Preview = {
  token: string;
  importedDays: number;
  probationUsed: number;
  reconciliation: Array<{
    start: string;
    end: string;
    entitlement: number;
    afterImportedApprovals: number;
    openingAdjustment: number;
    confirmedRemaining: number;
  }>;
};
async function api(path: string, body?: object) {
  const response = await fetch(path, {
    cache: "no-store",
    ...(body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {}),
  });
  const value = await response.json();
  if (!response.ok)
    throw new Error(value.error?.message ?? "The request failed");
  return value.data;
}
export function ServiceLeavePanel({
  canManage,
  active = true,
  onChange,
}: {
  canManage: boolean;
  active?: boolean;
  onChange?: () => void;
}) {
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [directoryLoading, setDirectoryLoading] = useState(true);
  const [selected, setSelected] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [verified, setVerified] = useState(false);
  const [commencement, setCommencement] = useState("");
  const [employeeType, setEmployeeType] = useState<"existing" | "new">(
    "existing",
  );
  const [contractStart, setContractStart] = useState("");
  const [years, setYears] = useState<1 | 2>(1);
  const [entitlement, setEntitlement] = useState(21);
  const [probationEnd, setProbationEnd] = useState("");
  const [allowance, setAllowance] = useState(5);
  const [probationUsed, setProbationUsed] = useState(0);
  const [opening, setOpening] = useState(["", ""]);
  const [note, setNote] = useState("");
  const [periodId, setPeriodId] = useState("");
  const [days, setDays] = useState("");
  const [action, setAction] = useState("carryover");
  async function refreshList() {
    setEmployees((await api("/api/v1/service-leave")).employees);
  }
  useEffect(() => {
    if (!active) return;
    let mounted = true;
    api("/api/v1/service-leave")
      .then((v) => {
        if (mounted) {
          setEmployees(v.employees);
        }
      })
      .catch((e) => {
        if (mounted) setError(e.message);
      })
      .finally(() => {
        if (mounted) setDirectoryLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [active]);
  useEffect(() => {
    const timer = window.setTimeout(
      () =>
        setSelected(
          new URLSearchParams(window.location.search).get("employee") ?? "",
        ),
      0,
    );
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    let active = true;
    if (selected)
      api(`/api/v1/service-leave/${encodeURIComponent(selected)}`)
        .then((v) => {
          if (!active) return;
          setDetail(v);
          setCommencement(v.profile?.commencement ?? "");
          setProbationEnd(v.profile?.probationEnd ?? "");
          setAllowance(v.profile?.probationAllowance ?? 5);
          setContractStart("");
          setYears(1);
          setEntitlement(21);
          setEmployeeType("existing");
          setProbationUsed(0);
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    return () => {
      active = false;
    };
  }, [selected]);
  function selectEmployee(id: string) {
    setSelected(id);
    setDetail(null);
    setPreview(null);
    setVerified(false);
    setNote("");
    setError("");
    setMessage("");
    setOpening(["", ""]);
    setPeriodId("");
    setDays("");
  }
  function invalidate() {
    setPreview(null);
    setVerified(false);
    setMessage("");
  }
  function updateCommencement(value: string) {
    setCommencement(value);
    invalidate();
    if (!value) return;
    setProbationEnd(addDays(value, 180));
    let offset = detail
      ? Math.max(
          0,
          Number(detail.today.slice(0, 4)) - Number(value.slice(0, 4)),
        )
      : 0;
    if (detail && anniversary(value, offset) > detail.today)
      offset = Math.max(0, offset - 1);
    setContractStart(
      employeeType === "new" ? value : anniversary(value, offset),
    );
  }
  async function send(body: object) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const value = await api(
        `/api/v1/service-leave/${encodeURIComponent(selected)}`,
        body,
      );
      if (value.preview) {
        setPreview(value.preview);
        setVerified(false);
      }
      if (value.detail) {
        onChange?.();
        setDetail(value.detail);
        setPreview(null);
        setNote("");
        setDays("");
        setMessage("Saved in the test Supabase database.");
        await refreshList();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }
  function setup(action: "preview" | "activate") {
    const data: ServiceSetup = {
      commencement,
      employeeType,
      contractStart,
      contractYears: years,
      entitlement,
      probationEnd: employeeType === "new" ? probationEnd : null,
      probationAllowance: allowance,
      probationUsed,
      openingRemaining: opening.slice(0, years).map(Number),
      note,
      ...(preview ? { previewToken: preview.token } : {}),
    };
    void send({ action, setup: data });
  }
  const visible = employees.filter(
    (e) =>
      e.active &&
      (e.name + " " + e.department)
        .toLowerCase()
        .includes(search.toLowerCase()) &&
      (filter === "all" ||
        (filter === "setup" && !e.commencement) ||
        (filter === "reminders" && e.reminder_due) ||
        (filter === "carryover" && e.carryover_due)),
  );
  const profile = detail?.profile;
  const current = detail?.periods.find(
    (p) => p.start <= detail.today && detail.today < p.end,
  );
  const next = current
    ? detail?.periods.find(
        (p) => p.start === current.end && p.contractId === current.contractId,
      )
    : null;
  return (
    <section
      className="service-leave-panel"
      aria-label="Employment and leave years"
    >
      <div className="service-leave-heading">
        <h2>Employment &amp; leave years</h2>
        <p>
          Leave years start on the employee’s commencement anniversary. Choose
          someone to review their balance or set up their contract.
        </p>
        <p className="service-leave-test">
          Test workspace · HR reminders go to{" "}
          <a href="http://127.0.0.1:8026" target="_blank" rel="noreferrer">
            Mailpit
          </a>
          .
        </p>
      </div>
      <div className="service-leave-workspace">
        <aside
          className="service-employee-directory"
          aria-label="Choose an employee"
        >
          <div className="service-directory-heading">
            <strong>Your team</strong>
            <span>
              {directoryLoading
                ? "Loading…"
                : `${employees.filter((e) => e.active).length} employees`}
            </span>
          </div>
          <div className="service-directory-controls">
            <label>
              Find employee
              <input
                type="search"
                value={search}
                disabled={busy}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Name or department"
              />
            </label>
            <label>
              Show
              <select
                value={filter}
                disabled={busy}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="all">All active employees</option>
                <option value="setup">Awaiting employment setup</option>
                <option value="reminders">Anniversary within 60 days</option>
                <option value="carryover">
                  Unused days awaiting HR decision
                </option>
              </select>
            </label>
          </div>
          <div
            className="service-employee-list"
            role="group"
            aria-label="Employees matching filters"
          >
            {visible.map((e) => (
              <button
                type="button"
                key={e.id}
                disabled={busy}
                aria-pressed={selected === e.id}
                onClick={() => selectEmployee(e.id)}
              >
                <span className="directory-avatar" aria-hidden="true">
                  {e.name
                    .trim()
                    .split(/\s+/)
                    .slice(0, 2)
                    .map((n) => n[0])
                    .join("")}
                </span>
                <span className="directory-person">
                  <strong>{e.name}</strong>
                  <small>{e.department}</small>
                  <span
                    className={`directory-status ${!e.commencement ? "needs-setup" : "configured"}`}
                  >
                    {!e.commencement
                      ? "Needs setup"
                      : e.reminder_due
                        ? "Anniversary approaching"
                        : e.carryover_due
                          ? "Carryover to review"
                          : "Configured"}
                  </span>
                </span>
                <UiIcon name="chevron" />
              </button>
            ))}
            {directoryLoading ? (
              <p className="directory-empty" role="status">
                Loading your team…
              </p>
            ) : !visible.length ? (
              <p className="directory-empty">
                No employees match these filters.
              </p>
            ) : null}
          </div>
        </aside>
        <div className="service-employee-content" aria-busy={busy}>
          {error ? (
            <p className="service-leave-error" role="alert">
              {error}
            </p>
          ) : null}
          {message ? <p role="status">{message}</p> : null}
          {selected && !detail && !error ? (
            <p role="status">Loading employment details…</p>
          ) : null}
          {!selected ? (
            <div className="service-selection-empty">
              <span className="empty-state-icon">
                <UiIcon name="people" />
              </span>
              <h3>Every employee has their own leave year</h3>
              <p>
                Select an employee to see their contract, balance and upcoming
                anniversary.
              </p>
              <ol>
                <li>Confirm employment and contract dates.</li>
                <li>Review probation and opening balances.</li>
                <li>Preview and activate when HR records agree.</li>
              </ol>
              <small>
                Employees awaiting setup continue with their calendar-year
                balances.
              </small>
            </div>
          ) : null}
          {detail ? (
            <div className="service-leave-detail">
              <h3>{detail.employee.name}</h3>
              {!profile ? (
                <>
                  <p>
                    Employment details have not been confirmed. Existing
                    calendar-year balances:{" "}
                    {detail.legacy
                      .map((b) => `${b.year}: ${b.available} days`)
                      .join(" · ") || "No recorded account"}
                    .
                  </p>
                  {canManage ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        setup("preview");
                      }}
                      onChange={invalidate}
                    >
                      <fieldset disabled={busy}>
                        <legend>Employment setup</legend>
                        <div className="service-leave-fields">
                          <p className="form-section-label">
                            <span>01</span> Employment &amp; contract
                          </p>
                          <label>
                            Employee status
                            <select
                              value={employeeType}
                              onChange={(e) => {
                                const v = e.target.value as "existing" | "new";
                                setEmployeeType(v);
                                if (v === "new" && commencement)
                                  setContractStart(commencement);
                              }}
                            >
                              <option value="existing">
                                Existing — probation completed / exempt
                              </option>
                              <option value="new">
                                New — probation applies
                              </option>
                            </select>
                          </label>
                          <label>
                            Original commencement date
                            <input
                              type="date"
                              required
                              value={commencement}
                              onChange={(e) =>
                                updateCommencement(e.target.value)
                              }
                            />
                            <small>
                              Use the verified joining date, including service
                              before renewal.
                            </small>
                          </label>
                          <label>
                            Current contract starts
                            <input
                              type="date"
                              required
                              value={contractStart}
                              onChange={(e) => setContractStart(e.target.value)}
                            />
                            <small>
                              A commencement anniversary; include both years of
                              an existing two-year contract.
                            </small>
                          </label>
                          <label>
                            Contract length
                            <select
                              value={years}
                              onChange={(e) =>
                                setYears(Number(e.target.value) as 1 | 2)
                              }
                            >
                              <option value={1}>One year</option>
                              <option value={2}>
                                Two years — borrowing allowed
                              </option>
                            </select>
                          </label>
                          <label>
                            Days granted per leave year
                            <input
                              type="number"
                              required
                              min={1}
                              max={60}
                              value={entitlement}
                              onChange={(e) =>
                                setEntitlement(Number(e.target.value))
                              }
                            />
                          </label>
                          {employeeType === "new" ? (
                            <>
                              <p className="form-section-label">
                                <span>02</span> Probation allowance
                              </p>
                              <label>
                                First day after probation
                                <input
                                  type="date"
                                  required
                                  value={probationEnd}
                                  onChange={(e) =>
                                    setProbationEnd(e.target.value)
                                  }
                                />
                                <small>
                                  Defaults to 180 days. HR must account for any
                                  excluded days.
                                </small>
                              </label>
                              <label>
                                Total days allowed during probation
                                <input
                                  type="number"
                                  required
                                  min={0}
                                  max={entitlement}
                                  value={allowance}
                                  onChange={(e) =>
                                    setAllowance(Number(e.target.value))
                                  }
                                />
                                <small>
                                  Included in the first year’s allowance.
                                </small>
                              </label>
                            </>
                          ) : null}
                          <p className="form-section-label">
                            <span>{employeeType === "new" ? "03" : "02"}</span>{" "}
                            Verified opening balances
                          </p>
                          {Array.from({ length: years }, (_, i) => (
                            <label key={i}>
                              Confirmed remaining days — year {i + 1}
                              <input
                                type="number"
                                required
                                min={0}
                                max={366}
                                value={opening[i]}
                                onChange={(e) =>
                                  setOpening((o) =>
                                    o.map((v, j) =>
                                      j === i ? e.target.value : v,
                                    ),
                                  )
                                }
                              />
                              <small>
                                After all approved leave, including future
                                bookings and any borrowing. Enter the
                                HR-reconciled balance.
                              </small>
                            </label>
                          ))}
                          {employeeType === "new" ? (
                            <label>
                              Probation days already used / approved
                              <input
                                type="number"
                                required
                                min={0}
                                max={allowance}
                                value={probationUsed}
                                onChange={(e) =>
                                  setProbationUsed(Number(e.target.value))
                                }
                              />
                              <small>
                                Include off-system usage and approved future
                                days during probation. These must also be
                                reflected in the remaining balance.
                              </small>
                            </label>
                          ) : null}
                        </div>
                        <label>
                          Reconciliation note
                          <textarea
                            required
                            minLength={3}
                            maxLength={1000}
                            value={note}
                            onChange={(e) => setNote(e.target.value)}
                            placeholder="Explain the verified dates and opening balances"
                          />
                        </label>
                        <button type="submit">
                          {busy ? "Checking…" : "Preview opening balances"}
                        </button>
                      </fieldset>
                    </form>
                  ) : (
                    <p>HR or the Director can configure this employee.</p>
                  )}
                  {preview ? (
                    <div className="service-leave-preview">
                      <h4>Review before activating</h4>
                      <p>
                        {preview.importedDays} approved leave days will be
                        linked to the new accounts. {preview.probationUsed}{" "}
                        approved days fall within probation. Existing
                        calendar-year history will be retained.
                      </p>
                      <div className="service-leave-table">
                        <table>
                          <thead>
                            <tr>
                              <th>Leave year</th>
                              <th>Grant</th>
                              <th>After imported leave</th>
                              <th>Opening adjustment</th>
                              <th>Confirmed remaining</th>
                            </tr>
                          </thead>
                          <tbody>
                            {preview.reconciliation.map((p) => (
                              <tr key={p.start}>
                                <td>
                                  {p.start} – {p.end}
                                </td>
                                <td>{p.entitlement}</td>
                                <td>{p.afterImportedApprovals}</td>
                                <td>
                                  {p.openingAdjustment > 0 ? "+" : ""}
                                  {p.openingAdjustment}
                                </td>
                                <td>{p.confirmedRemaining}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <label className="service-leave-check">
                        <input
                          type="checkbox"
                          checked={verified}
                          disabled={busy}
                          onChange={(e) => setVerified(e.target.checked)}
                        />
                        I have verified the commencement date, contract and
                        balances against HR records. These become the employee’s
                        active leave accounts.
                      </label>
                      <button
                        disabled={!verified || busy}
                        onClick={() => setup("activate")}
                      >
                        {busy
                          ? "Activating…"
                          : "Activate commencement-based leave"}
                      </button>
                    </div>
                  ) : null}
                </>
              ) : (
                <>
                  <p>
                    Commenced <strong>{profile.commencement}</strong> ·{" "}
                    {profile.probationEnd
                      ? `Probation applies to leave before ${profile.probationEnd}`
                      : "Probation completed / exempt"}
                  </p>
                  <div className="service-leave-stats">
                    <div>
                      <span>Remaining in current leave year</span>
                      <strong>
                        {current?.available ?? "No current contract"}
                      </strong>
                    </div>
                    <div>
                      <span>Available to borrow after probation</span>
                      <strong>{next?.available ?? 0}</strong>
                    </div>
                    <div>
                      <span>Remaining probation allowance</span>
                      <strong>
                        {profile.probationEnd &&
                        detail.today < profile.probationEnd
                          ? Math.max(
                              0,
                              profile.probationAllowance - detail.probationUsed,
                            )
                          : "Not in probation"}
                      </strong>
                    </div>
                  </div>
                  <div className="service-leave-table">
                    <table>
                      <thead>
                        <tr>
                          <th>Leave year</th>
                          <th>Grant</th>
                          <th>Approved charges</th>
                          <th>Borrowed from this year</th>
                          <th>Adjustments / transfers</th>
                          <th>Pending days</th>
                          <th>Remaining</th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.periods.map((p) => (
                          <tr key={p.id}>
                            <td>
                              {p.start} – {addDays(p.end, -1)}
                              {p.end <= detail.today && p.available > 0 ? (
                                <small>Awaiting HR carryover decision</small>
                              ) : null}
                            </td>
                            <td>{p.entitlement}</td>
                            <td>{p.used}</td>
                            <td>{p.borrowed}</td>
                            <td>{p.adjustment}</td>
                            <td>{p.pending}</td>
                            <td>
                              <strong>{p.available}</strong>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p>
                    Pending requests do not reserve days. Borrowed days are
                    included in approved charges. Carryover requires HR approval
                    after the leave year ends.
                  </p>
                  {canManage ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const base = { action, version: profile.version, note };
                        void send(
                          action === "renew"
                            ? { ...base, years, entitlement }
                            : action === "probation"
                              ? {
                                  ...base,
                                  probationEnd: probationEnd || null,
                                  allowance,
                                }
                              : { ...base, periodId, days: Number(days) },
                        );
                      }}
                    >
                      <fieldset disabled={busy}>
                        <legend>HR leave administration</legend>
                        <div className="service-leave-fields">
                          <label>
                            Action
                            <select
                              value={action}
                              onChange={(e) => {
                                setAction(e.target.value);
                                setNote("");
                                setDays("");
                              }}
                            >
                              <option value="carryover">
                                Approve unused days for carryover
                              </option>
                              <option value="probation">
                                Update probation allowance / end date
                              </option>
                              <option value="renew">
                                Record confirmed contract renewal
                              </option>
                              <option value="adjust">
                                Correct a balance with an audit note
                              </option>
                            </select>
                          </label>
                          {action === "carryover" || action === "adjust" ? (
                            <>
                              <label>
                                Leave year
                                <select
                                  required
                                  value={periodId}
                                  onChange={(e) => setPeriodId(e.target.value)}
                                >
                                  <option value="">Choose leave year</option>
                                  {detail.periods
                                    .filter(
                                      (p) =>
                                        action === "adjust" ||
                                        (p.end <= detail.today &&
                                          p.available > 0),
                                    )
                                    .map((p) => (
                                      <option key={p.id} value={p.id}>
                                        {p.start} – {addDays(p.end, -1)} ·{" "}
                                        {p.available} remaining
                                      </option>
                                    ))}
                                </select>
                              </label>
                              <label>
                                {action === "carryover"
                                  ? "Days to carry forward"
                                  : "Days to add (+) or remove (−)"}
                                <input
                                  type="number"
                                  required
                                  min={action === "carryover" ? 1 : -366}
                                  max={366}
                                  value={days}
                                  onChange={(e) => setDays(e.target.value)}
                                />
                              </label>
                            </>
                          ) : null}
                          {action === "probation" ? (
                            <>
                              <label>
                                First day after probation
                                <input
                                  type="date"
                                  value={probationEnd}
                                  onChange={(e) =>
                                    setProbationEnd(e.target.value)
                                  }
                                />
                                <small>
                                  Leave blank only to record completed / exempt
                                  probation.
                                </small>
                              </label>
                              <label>
                                Total probation allowance
                                <input
                                  type="number"
                                  min={0}
                                  max={60}
                                  required
                                  value={allowance}
                                  onChange={(e) =>
                                    setAllowance(Number(e.target.value))
                                  }
                                />
                              </label>
                            </>
                          ) : null}
                          {action === "renew" ? (
                            <>
                              <label>
                                Renewal length
                                <select
                                  value={years}
                                  onChange={(e) =>
                                    setYears(Number(e.target.value) as 1 | 2)
                                  }
                                >
                                  <option value={1}>One year</option>
                                  <option value={2}>Two years</option>
                                </select>
                                <small>
                                  Starts {detail.periods.at(-1)?.end}; original
                                  commencement date stays the same.
                                </small>
                              </label>
                              <label>
                                Days per new leave year
                                <input
                                  type="number"
                                  min={1}
                                  max={60}
                                  required
                                  value={entitlement}
                                  onChange={(e) =>
                                    setEntitlement(Number(e.target.value))
                                  }
                                />
                              </label>
                            </>
                          ) : null}
                        </div>
                        <label>
                          Reason / HR record
                          <textarea
                            required
                            minLength={3}
                            maxLength={1000}
                            value={note}
                            onChange={(e) => setNote(e.target.value)}
                          />
                        </label>
                        <button type="submit">
                          {busy ? "Saving…" : "Save HR decision"}
                        </button>
                      </fieldset>
                    </form>
                  ) : null}
                  <details>
                    <summary>
                      Employment and balance audit history (
                      {detail.audit.length})
                    </summary>
                    {detail.audit.map((a) => (
                      <p key={a.id}>
                        <strong>{a.action}</strong> · {a.actor} ·{" "}
                        {String(a.created_at)}
                        <br />
                        {a.note}
                      </p>
                    ))}
                  </details>
                  <details>
                    <summary>
                      Leave transactions (latest {detail.ledger.length})
                    </summary>
                    <div className="service-leave-table">
                      <table>
                        <thead>
                          <tr>
                            <th>Entry</th>
                            <th>Leave date</th>
                            <th>Days</th>
                            <th>Recorded by</th>
                            <th>Reason</th>
                          </tr>
                        </thead>
                        <tbody>
                          {detail.ledger.map((l) => (
                            <tr key={l.id}>
                              <td>
                                {l.kind}
                                {l.borrowed ? " · borrowed" : ""}
                                {l.request_id ? (
                                  <a
                                    href={`/requests?id=${encodeURIComponent(l.request_id)}`}
                                  >
                                    {" "}
                                    Open request
                                  </a>
                                ) : null}
                              </td>
                              <td>{String(l.leave_date ?? "").slice(0, 10)}</td>
                              <td>{l.days}</td>
                              <td>{l.actor}</td>
                              <td>{l.note}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>
                </>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
