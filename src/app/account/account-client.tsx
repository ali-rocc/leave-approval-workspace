"use client";

import { SecureShell } from "@/app/_components/secure-shell";
import type { AuthenticatedUser } from "@/lib/domain/approval-ui";

interface AccountClientProps {
  clinicName: string;
  user: AuthenticatedUser;
}

export function AccountClient({ clinicName, user }: AccountClientProps) {
  return (
    <SecureShell active="account" clinicName={clinicName} user={user}>
      <main className="account-security-workspace">
        <header className="request-topbar">
          <div>
            <p className="page-kicker">Personal security</p>
            <h1>Account</h1>
          </div>
          <div className="request-user-context">
            <span>{user.name}</span>
            <small>
              {user.role === "manager"
                ? "Direct Supervisor"
                : user.role === "hr_manager"
                  ? "HR Manager"
                  : user.role === "director"
                    ? "Medical Director"
                    : "Viewer"}
            </small>
          </div>
        </header>

        <div className="account-security-grid">
          <section
            aria-labelledby="account-email-title"
            className="account-security-card"
          >
            <div className="account-security-heading">
              <h2 id="account-email-title">Sign-in email</h2>
              <p>
                Your sign-in email is managed by an administrator and cannot be
                changed from this application.
              </p>
            </div>

            <div className="account-current-email">
              <span>Current sign-in email</span>
              <strong>{user.email}</strong>
            </div>

            <div className="account-security-success" role="status">
              <strong>Email changes are disabled</strong>
              <p>
                Contact an authorized administrator if the email shown above is
                incorrect or no longer accessible.
              </p>
            </div>
          </section>
        </div>
      </main>
    </SecureShell>
  );
}
