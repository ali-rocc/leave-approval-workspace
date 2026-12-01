"use client";

import { useRouter } from "next/navigation";
import { FormEvent, useState } from "react";

import { BrandLogo } from "@/app/_components/brand-logo";
import { loginPathFor } from "@/lib/auth/return-path";
import { apiErrorCode, apiErrorMessage } from "@/lib/domain/approval-ui";

export function ChangePasswordClient({
  nextPath,
}: {
  nextPath: string | null;
}) {
  const router = useRouter();
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setError("");
    if (newPassword.length < 12) {
      setError("Your new password must contain at least 12 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("The new passwords do not match.");
      return;
    }
    if (currentPassword === newPassword) {
      setError(
        "Choose a new password that is different from your current one.",
      );
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch("/api/v1/auth/change-password", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        if (
          response.status === 401 &&
          apiErrorCode(payload) === "AUTHENTICATION_REQUIRED"
        ) {
          router.replace(loginPathFor(nextPath));
          return;
        }
        setError(
          apiErrorMessage(payload, "The password could not be changed."),
        );
        return;
      }
      window.location.replace(nextPath ?? "/");
      return;
    } catch {
      setError(
        "The clinic server could not be reached. Check the network and retry.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="auth-page compact-auth-page">
      <section className="password-card" aria-labelledby="password-title">
        <div className="auth-brand">
          <BrandLogo className="auth-brand-logo" />
          <span>
            <strong>Leave Approval Workspace</strong>
            <small>Leave workspace</small>
          </span>
        </div>

        <div className="auth-heading">
          <p className="page-kicker">Required update</p>
          <h1 id="password-title">Choose a private password</h1>
          <p>Your temporary password must be replaced before you continue.</p>
        </div>

        <form className="auth-form" onSubmit={submit}>
          <label>
            <span>Current password</span>
            <input
              autoComplete="current-password"
              onChange={(event) => setCurrentPassword(event.target.value)}
              required
              type="password"
              value={currentPassword}
            />
          </label>
          <label>
            <span>New password</span>
            <input
              aria-describedby="password-guidance"
              autoComplete="new-password"
              minLength={12}
              onChange={(event) => setNewPassword(event.target.value)}
              required
              type="password"
              value={newPassword}
            />
          </label>
          <label>
            <span>Confirm new password</span>
            <input
              autoComplete="new-password"
              minLength={12}
              onChange={(event) => setConfirmPassword(event.target.value)}
              required
              type="password"
              value={confirmPassword}
            />
          </label>
          <p className="password-guidance" id="password-guidance">
            Use at least 12 characters. A short sentence unique to this account
            works well.
          </p>

          {error ? (
            <div className="auth-error" role="alert">
              {error}
            </div>
          ) : null}

          <button className="auth-submit" disabled={submitting} type="submit">
            {submitting ? "Saving…" : "Save password and continue"}
          </button>
        </form>
      </section>
    </main>
  );
}
