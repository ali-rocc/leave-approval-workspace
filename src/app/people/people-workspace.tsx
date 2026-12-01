"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  DirectorSettingsPanels,
  type DepartmentOption,
} from "@/app/_components/director-settings-panels";
import { SecureShell, UiIcon } from "@/app/_components/secure-shell";
import type { AuthUser } from "@/lib/domain/auth";

export function PeopleWorkspace({
  currentUser,
  clinicName,
  departments,
}: {
  currentUser: AuthUser;
  clinicName: string;
  departments: DepartmentOption[];
}) {
  const router = useRouter();
  return (
    <SecureShell
      active="people"
      clinicName={clinicName}
      user={{ ...currentUser, name: currentUser.displayName }}
    >
      <main className="request-workspace people-workspace">
        <header className="request-topbar">
          <div>
            <p className="page-kicker">People &amp; balances</p>
            <h1>Employees</h1>
            <p className="workspace-description">
              Your team directory, contact details and department assignments.
            </p>
          </div>
          <Link className="workspace-header-link" href="/annual-leave">
            <UiIcon name="calendar" /> Employment &amp; leave balances{" "}
            <UiIcon name="chevron" />
          </Link>
        </header>
        <div
          className="workspace-context-links"
          aria-label="Related administration"
        >
          <span>Looking for something else?</span>
          <Link href="/settings?section=limits">
            Departments &amp; coverage limits
          </Link>
          <Link href="/settings?section=users">
            Login accounts &amp; permissions
          </Link>
          <Link href="/settings?section=schedules">Doctor schedules</Link>
        </div>
        <section
          className="people-directory-panel"
          aria-label="Employee directory"
        >
          <DirectorSettingsPanels
            activeTab="employees"
            currentUser={currentUser}
            departments={departments}
            onDirectoryChanged={async () => {
              router.refresh();
            }}
            onSelectTab={(tab) => {
              if (tab !== "employees") router.push(`/settings?section=${tab}`);
            }}
          />
        </section>
      </main>
    </SecureShell>
  );
}
