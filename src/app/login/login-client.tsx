"use client";

import { FormEvent, useState } from "react";

import { BrandLogo } from "@/app/_components/brand-logo";
import { loginContextFor } from "@/app/login/login-context";
import { changePasswordPathFor } from "@/lib/auth/return-path";
import { apiErrorMessage, parseSessionPayload } from "@/lib/domain/approval-ui";

export function LoginClient({
  emailChanged = false,
  nextPath,
}: {
  emailChanged?: boolean;
  nextPath: string | null;
}) {
  const loginContext = loginContextFor(nextPath);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const response = await fetch("/api/v1/auth/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        setError(
          response.status === 401 || response.status === 429
            ? loginContext.invalidCredentials
            : apiErrorMessage(payload, "Unable to sign in. Please try again."),
        );
        return;
      }
      const session = parseSessionPayload(payload);
      if (!session) {
        setError("The session response was incomplete. Please sign in again.");
        return;
      }
      const destination = session.user.mustChangePassword
        ? changePasswordPathFor(nextPath)
        : (nextPath ?? "/");
      window.location.replace(destination);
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
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="login-title">
        <div className="auth-form-pane">
          <div className="auth-brand">
            <BrandLogo className="auth-brand-logo" />
            <span>
              <strong>Leave Approval Workspace</strong>
              <small>Leave workspace</small>
            </span>
          </div>

          <div className="auth-heading">
            <p className="page-kicker">Secure access</p>
            <h1 id="login-title">{loginContext.heading}</h1>
            <p>{loginContext.description}</p>
          </div>

          <form className="auth-form" onSubmit={submit}>
            {emailChanged ? (
              <div className="auth-success" role="status">
                Email updated. Sign in with your new email address.
              </div>
            ) : null}
            <label>
              <span>{loginContext.emailLabel}</span>
              <input
                autoComplete="username"
                autoFocus
                inputMode="email"
                onChange={(event) => setEmail(event.target.value)}
                placeholder="name@example.com"
                required
                type="email"
                value={email}
              />
            </label>
            <label>
              <span>Password</span>
              <span className="auth-password-field">
                <input
                  autoComplete="current-password"
                  minLength={12}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                  type={showPassword ? "text" : "password"}
                  value={password}
                />
                <button
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  onClick={() => setShowPassword((visible) => !visible)}
                  type="button"
                >
                  {showPassword ? "Hide" : "Show"}
                </button>
              </span>
            </label>

            {error ? (
              <div className="auth-error" role="alert">
                {error}
              </div>
            ) : null}

            <button className="auth-submit" disabled={submitting} type="submit">
              {submitting
                ? loginContext.submittingLabel
                : loginContext.submitLabel}
            </button>
          </form>

          <p className="auth-help">
            Need access or a password reset? Contact your clinic director.
          </p>
        </div>

        <aside className="auth-context-pane" aria-label="Workspace information">
          <div className="auth-context-badge">Internal clinic system</div>
          <div>
            <p className="page-kicker">Coverage at a glance</p>
            <h2>Make leave decisions with the weekly roster in view.</h2>
            <p>
              Review requests, protect department coverage, and keep a complete
              decision history from one private workspace.
            </p>
          </div>
          <ul>
            <li>
              <span>01</span> Role-based access
            </li>
            <li>
              <span>02</span> Supervisor, HR, and director review
            </li>
            <li>
              <span>03</span> Permanent audit history
            </li>
          </ul>
        </aside>
      </section>
    </main>
  );
}
