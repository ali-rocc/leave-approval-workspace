"use client";

import {
  AnnualLeaveSettingsPanel,
  type DepartmentOption,
} from "@/app/_components/director-settings-panels";
import { SecureShell } from "@/app/_components/secure-shell";
import { useState } from "react";
import type { AuthenticatedUser } from "@/lib/domain/approval-ui";
import { ServiceLeavePanel } from "./service-leave-panel";
import { useWorkspaceReadCache } from "@/app/_components/workspace-cache-provider";

interface AnnualLeaveWorkspaceProps {
  serviceLeaveEnabled?: boolean;
  clinicName: string;
  departments: DepartmentOption[];
  user: AuthenticatedUser;
}

export function AnnualLeaveWorkspace({
  serviceLeaveEnabled = false,
  clinicName,
  departments,
  user,
}: AnnualLeaveWorkspaceProps) {
  const readCache = useWorkspaceReadCache(`${user.id}:${user.role}`);
  const [view, setView] = useState<"employment" | "calendar">(
    serviceLeaveEnabled ? "employment" : "calendar",
  );
  const [calendarVisited, setCalendarVisited] = useState(!serviceLeaveEnabled);
  return (
    <SecureShell active="annual_leave" clinicName={clinicName} user={user}>
      <main className="request-workspace annual-leave-workspace-page">
        <header className="request-topbar">
          <div>
            <p className="page-kicker">People &amp; balances</p>
            <h1>Annual leave</h1>
            <p className="workspace-description">
              Employment dates, available days and a clear record of every
              change.
            </p>
          </div>
          <div className="request-user-context">
            <span>{user.name}</span>
            <small>
              {serviceLeaveEnabled &&
              (user.role === "director" || user.role === "hr_manager")
                ? "Employment, leave balances and HR decisions"
                : user.role === "director"
                  ? "Balance administration and audit history"
                  : "Read-only balances and audit history"}
            </small>
          </div>
        </header>

        {serviceLeaveEnabled ? (
          <nav
            className="workspace-view-switch"
            aria-label="Annual leave views"
          >
            <button
              type="button"
              aria-pressed={view === "employment"}
              onClick={() => setView("employment")}
            >
              <strong>Employment &amp; leave years</strong>
              <span>Commencement, contracts &amp; HR decisions</span>
            </button>
            <button
              type="button"
              aria-pressed={view === "calendar"}
              onClick={() => {
                setCalendarVisited(true);
                setView("calendar");
              }}
            >
              <strong>Calendar-year balances</strong>
              <span>Employees awaiting setup &amp; previous records</span>
            </button>
          </nav>
        ) : null}
        <section
          aria-label="Annual leave balances"
          className="annual-leave-page-panel"
        >
          {serviceLeaveEnabled ? (
            <div hidden={view !== "employment"}>
              <ServiceLeavePanel
                active={view === "employment"}
                onChange={() => readCache.clear()}
                canManage={
                  user.role === "director" || user.role === "hr_manager"
                }
              />
            </div>
          ) : null}
          {calendarVisited ? (
            <div hidden={view !== "calendar"}>
              <div className="calendar-balance-view">
                {serviceLeaveEnabled ? (
                  <p className="workspace-info-note">
                    For configured employees, these are historical calendar-year
                    records. Use Employment &amp; leave years for current
                    balances and adjustments.
                  </p>
                ) : null}
                <AnnualLeaveSettingsPanel
                  active={view === "calendar"}
                  onChange={() => readCache.clear()}
                  canAdjust={user.role === "director"}
                  departments={departments}
                  readOnlyRole={
                    user.role === "director" ? "manager" : user.role
                  }
                />
              </div>
            </div>
          ) : null}
        </section>
      </main>
    </SecureShell>
  );
}
