# Secure accounts and approval workflow

## Access model

The entire application requires a named account stored in Supabase Postgres. Passwords use Node
scrypt with a random salt. Browser sessions are opaque random tokens; only SHA-256 token hashes are
stored. Sessions expire after 12 hours and the cookie is `HttpOnly`, `SameSite=Lax`, and `Secure` in
production.

- **Viewer**: redacted pending/approved calendar only.
- **Direct Supervisor** (stored internally as `manager` for compatibility): assigned department
  requests and the first coverage/replacement check.
- **HR Manager**: organization-wide requests at the HR stage, with read-only annual-leave and
  monthly-excuse balances; can manage the employee roster (add, edit, archive, and restore).
- **Medical Director**: all requests, final decisions, cancellations, annual-leave adjustments,
  settings, employee directory, and accounts.

Creating or resetting an account forces a password change. Password resets, deactivation, logout,
role-sensitive account changes, and explicit revocation invalidate sessions. Database protection
prevents deactivating or demoting the final active director.

Bootstrap the first director without storing a plaintext credential in source or configuration:

```powershell
npm run user:bootstrap -- director.alpha@example.test "Sample Director Alpha"
```

The generated temporary password is printed once. Reset and inspection commands are:

```powershell
npm run user:reset-password -- director.alpha@example.test
npm run user:list
```

## Active workflow

Every new leave or excuse request follows one fixed, ordered workflow:

1. The **Direct Supervisor** confirms that department coverage or a replacement is available.
2. An **HR Manager** verifies the applicable annual-leave balance, monthly four-hour excuse bank,
   or policy eligibility. The server independently validates tracked balances; the checkbox alone
   is never trusted.
3. The **Medical Director** makes the final approval or rejection.

The form's selected supervisor email is matched to an active Direct Supervisor account first. If
it is absent or cannot be matched, the supervisor assigned to the employee's resolved department is
used. Intake still succeeds when no supervisor can be resolved, but a Medical Director must assign
one before review can start. If there is no active HR Manager, the request pauses and directors are
notified to create or reactivate that required account; neither earlier stage can be bypassed.

Supervisor and HR approvals keep the request pending and create separate immutable audit entries.
Only final Medical Director approval changes it to approved and deducts annual-leave days or excuse
minutes. Balance availability is checked again atomically at final approval because another request
could consume the balance between HR review and the final decision. Reopening starts a new approval
cycle at the Direct Supervisor stage and preserves every old action.

## State and audit rules

Rejected and cancelled requests do not appear on the calendar, but remain in Requests history.
Pending and approved requests remain visible. Reopening increments `approval_cycle`, preserves all
prior audit entries, and restarts the request's snapshotted workflow.

Rejection, cancellation, and reopening require notes. Medical Directors can cancel pending or
approved requests. Each workflow mutation supplies the current request `version`; stale or
concurrent actions return `409 Conflict`. Status, immutable approval action, history, and any
resulting notification are committed transactionally in Supabase.

Private employee email, reason, notes, supervisor, document link, and audit history are fetched only
from the authorized detail API. Drive links open with `noopener` and `noreferrer` and remain subject
to Google Drive permissions.

Directors can correct the start and end dates of pending or approved leave
requests from the private Requests detail drawer. A reason and the current
request version are mandatory. The database preserves the old and new ranges
as an immutable amendment; rejected and cancelled history cannot be edited.
Changing a pending request starts a new approval cycle so an approval for the
old duration is never reused. Changing an approved annual request restores the
old charge and applies the recalculated scheduled-day charge atomically.

## Email review

n8n claims notification-outbox jobs through a narrowly scoped bearer secret and sends the rendered
supervisor, HR, or director email. Email links only open the authenticated review screen; a browser `GET`
never changes workflow state. Approval requires explicit confirmation, and rejection requires a
note. Acting in the web UI first makes any old email intent stale through the request version check.
n8n does not select reviewers or apply role filters: it sends every claimed job to
the `recipientEmail` chosen transactionally by Supabase. Department routing changes therefore do
not require importing or republishing the delivery workflow.

## Rollout

1. Create a Supabase test project and apply `supabase/migrations` in filename order.
2. Configure server-only Supabase and application secrets in Vercel.
3. Bootstrap the first director and replace the temporary password.
4. Create Direct Supervisor, HR Manager, and viewer accounts in **Settings > Users**.
5. Assign the Direct Supervisor to the sample employee's department in
   **Settings > Workflow & routing**, and reload to verify persistence.
6. Import and configure both n8n workflows.
7. Replace the placeholder workflow origins with the deployed HTTPS origin.
8. Submit one synthetic request and complete supervisor, HR, and director decisions from the emails.
9. Verify calendar state, Requests history, and audit events before enabling a real form.

The sample `example.test` addresses do not deliver. Use inboxes you control only after the synthetic
end-to-end test and after production HTTPS is active.
