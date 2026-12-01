"use client";

import { useLinkStatus } from "next/link";
import { WorkspaceLink as Link } from "@/app/_components/workspace-link";
import { useWorkspaceReadCache } from "@/app/_components/workspace-cache-provider";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { useState } from "react";

import { BrandLogo } from "@/app/_components/brand-logo";
import { RequestNotice } from "@/app/_components/request-notice";
import { SubmissionNotice } from "@/app/_components/submission-notice";
import type { AuthenticatedUser } from "@/lib/domain/approval-ui";

type IconName =
  | "calendar"
  | "requests"
  | "settings"
  | "logout"
  | "search"
  | "filter"
  | "close"
  | "chevron"
  | "document"
  | "check"
  | "x"
  | "history"
  | "user"
  | "people"
  | "clock"
  | "menu";

export function UiIcon({ name }: { name: IconName }) {
  const paths: Record<IconName, ReactNode> = {
    people: (
      <>
        <circle cx="9" cy="8" r="3" />
        <path d="M3 21v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6M21 21v-2a6 6 0 0 0-4-5.65" />
      </>
    ),
    clock: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 7v5l3 2" />
      </>
    ),
    menu: <path d="M4 6h16M4 12h16M4 18h16" />,
    calendar: (
      <>
        <rect x="3" y="5" width="18" height="16" rx="2" />
        <path d="M16 3v4M8 3v4M3 10h18" />
      </>
    ),
    requests: (
      <>
        <path d="M9 11l3 3L22 4" />
        <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
      </>
    ),
    settings: (
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06a1.7 1.7 0 0 0-1.88-.34A1.7 1.7 0 0 0 14 20.91V21h-4v-.09a1.7 1.7 0 0 0-2.88-1.21l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 3.09 14H3v-4h.09a1.7 1.7 0 0 0 1.2-2.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 10 3.09V3h4v.09a1.7 1.7 0 0 0 2.88 1.2l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 20.91 10H21v4h-.09A1.7 1.7 0 0 0 19.4 15Z" />
      </>
    ),
    logout: (
      <>
        <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
        <path d="m16 17 5-5-5-5M21 12H9" />
      </>
    ),
    search: (
      <>
        <circle cx="11" cy="11" r="8" />
        <path d="m21 21-4.35-4.35" />
      </>
    ),
    filter: (
      <>
        <path d="M4 4h16l-6 7v6l-4 2v-8Z" />
      </>
    ),
    close: <path d="M18 6 6 18M6 6l12 12" />,
    chevron: <path d="m9 18 6-6-6-6" />,
    document: (
      <>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" />
        <path d="M14 2v6h6M8 13h8M8 17h6" />
      </>
    ),
    check: <path d="m5 12 4 4L19 6" />,
    x: <path d="M18 6 6 18M6 6l12 12" />,
    history: (
      <>
        <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
        <path d="M3 3v5h5M12 7v5l3 2" />
      </>
    ),
    user: (
      <>
        <circle cx="12" cy="8" r="4" />
        <path d="M4 21a8 8 0 0 1 16 0" />
      </>
    ),
  };

  return (
    <svg
      aria-hidden="true"
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name]}
    </svg>
  );
}

interface SecureShellProps {
  active: SecureNavigationSection;
  user: AuthenticatedUser;
  children: ReactNode;
  clinicName?: string;
}

interface SecureSidebarProps {
  active: SecureNavigationSection;
  user: AuthenticatedUser;
  clinicName?: string;
  onOpenSettings?: () => void;
}

export type SecureNavigationSection =
  | "account"
  | "annual_leave"
  | "calendar"
  | "excuse_balances"
  | "leave_registry"
  | "requests"
  | "submissions"
  | "people"
  | "settings";

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

export function userRoleLabel(role: AuthenticatedUser["role"]): string {
  const labels: Record<AuthenticatedUser["role"], string> = {
    director: "Medical Director",
    hr_manager: "HR Manager",
    manager: "Direct Supervisor",
    viewer: "Viewer",
  };
  return labels[role];
}

function NavigationProgress() {
  const { pending } = useLinkStatus();
  return (
    <span
      className={`navigation-progress${pending ? " pending" : ""}`}
      role="status"
    >
      {pending ? <span className="sr-only">Opening page...</span> : null}
    </span>
  );
}

export function SecureSidebar({
  active,
  user,
  clinicName = "Leave Approval Workspace",
}: SecureSidebarProps) {
  const router = useRouter();
  const readCache = useWorkspaceReadCache(`${user.id}:${user.role}`);
  const [loggingOut, setLoggingOut] = useState(false);
  const [navigationOpen, setNavigationOpen] = useState(false);

  function navigationLink(
    section: SecureNavigationSection,
    href: string,
    label: string,
    icon: IconName,
  ) {
    return (
      <Link
        className={active === section ? "active" : ""}
        href={href}
        aria-current={active === section ? "page" : undefined}
        title={label}
        onClick={(event) => {
          if (
            active === section &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey &&
            !event.altKey
          )
            event.preventDefault();
        }}
      >
        <UiIcon name={icon} />
        <span>{label}</span>
        {section === "requests" ? (
          <RequestNotice scope={`${user.id}:${user.role}`} />
        ) : null}
        {section === "submissions" ? (
          <SubmissionNotice badge scope={`${user.id}:${user.role}`} />
        ) : null}
        <NavigationProgress />
      </Link>
    );
  }

  async function logout() {
    readCache.clear();
    setLoggingOut(true);
    try {
      await fetch("/api/v1/auth/logout", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
    } finally {
      router.replace("/login");
      router.refresh();
    }
  }

  return (
    <aside
      className={`secure-sidebar${navigationOpen ? " navigation-open" : ""}`}
    >
      <a className="workspace-skip-link" href="#workspace-content">
        Skip to content
      </a>
      <Link
        className="secure-brand"
        href="/"
        aria-label={`${clinicName} calendar`}
      >
        <BrandLogo className="secure-brand-logo" />
        <span className="secure-brand-copy">
          <strong>{clinicName}</strong>
          <small>People · leave · coverage</small>
        </span>
        <NavigationProgress />
      </Link>

      <button
        className="navigation-toggle"
        type="button"
        aria-controls="workspace-navigation"
        aria-expanded={navigationOpen}
        onClick={() => setNavigationOpen(!navigationOpen)}
      >
        <UiIcon name={navigationOpen ? "close" : "menu"} />
        <span>{navigationOpen ? "Close menu" : "Menu"}</span>
      </button>
      <nav
        id="workspace-navigation"
        className="secure-nav"
        aria-label="Primary navigation"
      >
        <div className="navigation-group">
          <p className="navigation-label">Daily work</p>
          {navigationLink("calendar", "/", "Calendar", "calendar")}
          {user.role !== "viewer"
            ? navigationLink("requests", "/requests", "Requests", "requests")
            : null}

          {user.role === "hr_manager" || user.role === "director"
            ? navigationLink(
                "submissions",
                "/submissions",
                "Submission issues",
                "history",
              )
            : null}
        </div>
        <div className="navigation-group">
          <p className="navigation-label">People &amp; balances</p>
          {user.role === "hr_manager" || user.role === "director"
            ? navigationLink("people", "/people", "Employees", "people")
            : null}
          {navigationLink(
            "annual_leave",
            "/annual-leave",
            "Annual leave",
            "calendar",
          )}
          {navigationLink(
            "excuse_balances",
            "/excuse-balances",
            "Excuse hours",
            "clock",
          )}
          {user.role !== "viewer"
            ? navigationLink(
                "leave_registry",
                "/leave-registry",
                "Leave registry",
                "document",
              )
            : null}
        </div>
        <div className="navigation-group">
          <p className="navigation-label">Workspace</p>
          {user.role === "director"
            ? navigationLink("settings", "/settings", "Settings", "settings")
            : null}
          {navigationLink("account", "/account", "My account", "user")}
        </div>
      </nav>

      <div className="secure-account-card">
        <Link
          aria-label="Open account security"
          className="secure-account-link"
          href="/account"
        >
          <span className="secure-avatar" aria-hidden="true">
            {initials(user.name) || "U"}
          </span>
          <span className="secure-account-copy">
            <strong>{user.name}</strong>
            <small>{userRoleLabel(user.role)}</small>
          </span>
        </Link>
        <button
          aria-label="Sign out"
          disabled={loggingOut}
          onClick={logout}
          title="Sign out"
          type="button"
        >
          <UiIcon name="logout" />
        </button>
      </div>
    </aside>
  );
}

export function SecureShell({
  active,
  user,
  children,
  clinicName,
}: SecureShellProps) {
  return (
    <div className="secure-app-frame">
      <SecureSidebar
        active={active}
        {...(clinicName ? { clinicName } : {})}
        user={user}
      />
      <span
        id="workspace-content"
        className="workspace-focus-target"
        tabIndex={-1}
      />
      {children}
    </div>
  );
}
