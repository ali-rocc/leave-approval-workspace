"use client";

import Link from "next/link";
import { useEffect } from "react";

import { BrandLogo } from "@/app/_components/brand-logo";

const EMAIL_CONFIRMATION_SESSION_KEY = "pending_email_confirmation_handoff";

export function ConfirmEmailClient() {
  useEffect(() => {
    // Remove any old token from the address bar and clear the tab-scoped
    // confirmation handoff. No request is sent to the confirmation API.
    window.history.replaceState(null, "", "/confirm-email");
    try {
      sessionStorage.removeItem(EMAIL_CONFIRMATION_SESSION_KEY);
    } catch {
      // Storage may be unavailable. The server endpoint is disabled as well.
    }
  }, []);

  return (
    <main className="auth-page compact-auth-page">
      <section className="password-card" aria-labelledby="confirm-email-title">
        <div className="auth-brand">
          <BrandLogo className="auth-brand-logo" />
          <span>
            <strong>Leave Approval Workspace</strong>
            <small>Account security</small>
          </span>
        </div>

        <div className="email-confirmation-status" aria-live="polite">
          <p className="page-kicker">Feature unavailable</p>
          <h1 id="confirm-email-title">Email changes are disabled</h1>
          <p>
            This application no longer allows users to replace their sign-in
            email. Any previous confirmation link is no longer valid.
          </p>
          <Link className="auth-submit" href="/account">
            Return to Account
          </Link>
        </div>
      </section>
    </main>
  );
}
