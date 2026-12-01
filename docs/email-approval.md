# Secure email and approval delivery

## Boundary

Email is a notification and entry point, not an alternate approval database. Supabase remains the
source of truth for assignment, role, workflow stage, required notes, approval cycle, optimistic
version, status history, and immutable approval actions.

```text
Google Form -> n8n intake -> signed API -> Supabase request transaction
                                            |
                                            +-> notification_outbox
                                                   |
                              app webhook -> n8n claim -> Gmail -> acknowledge
                                                   |
                                       HTTPS authenticated review link
                                                   |
                                  normal request action POST -> Supabase
```

## Notification lifecycle

- Every accepted leave or excuse submission queues one non-actionable `employee_receipt` addressed
  to the submitted employee email. It contains only a generic received-and-pending confirmation,
  has no links or private request details, and is not repeated by replay or reopening.
- Direct Supervisor routing is resolved when a request enters a workflow cycle. An active Direct
  Supervisor whose account email matches the supervisor selected in the form is the first choice.
  If that value is absent or unmatched, the supervisor configured for the employee's resolved
  department is used. The resulting account id is snapshotted on the request. The legacy outbox
  event name for this first stage remains `manager_review` for delivery compatibility.
- A new request with a resolved supervisor queues one actionable `manager_review` email for that
  supervisor.
- The same intake transaction queues a non-actionable `director_submission_notice` for every active
  director, so directors know about the submission immediately without bypassing required reviews.
- The director submission notice contains only the secure details link. It does not contain approve
  or reject links because the director stage has not started.
- If neither the form selection nor the department fallback resolves an active supervisor, each active
  director receives one non-actionable `unassigned_request` notice instead. A second informational
  notice is not queued.
- Supervisor approval queues an actionable `hr_review` email for every active HR Manager. If there
  is no active HR account, directors receive a non-actionable configuration warning.
- HR approval queues a new actionable `director_review` email for every active Medical Director.
  This marks the start of final review.
- A final decision queues exactly one non-actionable applicant message: `employee_approved`,
  `employee_rejected`, or `employee_cancelled`. It goes to the email submitted with the request and
  includes the reviewer-provided decision note as the reason. A normal approval may have no note;
  rejection and cancellation notes are required by the action API.
- Supervisor and HR approvals remain pending and do not send an applicant approval message. The
  applicant is notified only after the Medical Director's final decision.
- Reassignment queues a new notice for the newly assigned Direct Supervisor.
- Reopening starts a new cycle, resolves the form-first/department-fallback route again, snapshots
  it for that cycle, and queues the first applicable stage. Editing a department assignment does
  not silently reroute requests already in progress.
- Approval jobs become stale and are cancelled before delivery when the request is already decided,
  the workflow stage advances, the recipient is deactivated, or the assignment changes. A receipt
  confirms the original submission and remains deliverable across later workflow changes.
- A signed-in user who requests an account-email change queues one
  `account_email_verification` message to the new address. A newer request, cancellation,
  confirmation, or the 30-minute expiry makes an older queued verification job stale before claim.
- Successful confirmation queues one token-free `account_email_changed_alert` to the former
  address. It tells the user to contact a director if the change was unauthorized.
- Each authenticated claim pass checks the Riyadh calendar and queues one `employee_birthday`
  greeting per eligible active employee per year. The stored birthdate remains inside the
  director-only roster and Postgres; the claimed payload and rendered email contain neither the
  birthdate, birth year, nor age. February 29 birthdays use February 28 in non-leap years.

The outbox is written by Postgres triggers inside the request/action transaction. After commit, the
application sends a best-effort authenticated POST to n8n's
`/webhook/leave-approval-notifications` trigger. n8n then claims jobs through a server-only
endpoint; it never receives Supabase credentials and cannot call an approval action as a user.
The delivery workflow does not choose recipients or filter event types: it sends every claimed job
to the server-provided `recipientEmail`. Recipient selection and stale-job cancellation remain in
Supabase.

## Endpoints

### Claim

`POST /api/v1/integrations/n8n/notifications/claim`

```http
Authorization: Bearer <N8N_NOTIFICATION_SECRET>
Content-Type: application/json

{"limit":10,"leaseSeconds":300,"workerId":"n8n-email-delivery"}
```

The response contains already-rendered HTML/text. Reviewer jobs include HTTPS review URLs; employee
receipts, birthday greetings, and applicant decision updates include none. Decision updates expose only the immutable
decision note, status, type, and dates to the submitted applicant address. Account verification
HTML contains the short-lived confirmation URL, but the
response never contains a standalone token, email-change request id, derivation input, or token
hash. It excludes the employee's original request reason, submission notes, submitted employee
email, document URL, supervisor, and replacement details from email content.

### Acknowledge

`POST /api/v1/integrations/n8n/notifications/{jobId}/ack`

```http
Authorization: Bearer <N8N_NOTIFICATION_SECRET>
Content-Type: application/json

{"leaseToken":"...","providerMessageId":"..."}
```

Acknowledgement is idempotent for the same sent job and lease. A stale or replaced lease returns
`409 Conflict`.

## Security properties

- Ingestion and notification delivery use different 32+ character secrets.
- The notification secret is compared through fixed-length SHA-256 digests with constant-time
  equality.
- Account confirmation tokens are retry-stable 32-byte HMAC outputs derived with HKDF domain
  separation from non-browser deployment key material and a random request id plus account context. Supabase
  stores only `SHA-256(token)`. The token is transiently re-derived only when the app renders a
  current claimed job.
- Verification URLs use `/confirm-email#token=...`. URL fragments are not sent in HTTP request
  lines or `Referer` headers, and the confirmation page removes the fragment after reading it.
- Confirmation requires the same signed-in account and a same-origin, CSRF-protected `POST`; an
  email-scanner `GET` cannot change the account.
- Approval-review links contain no bearer token and grant no access by themselves. The email-change
  token is also insufficient without a session for the same account.
- `GET` never changes request state.
- The recipient must sign in to the active Direct Supervisor, an active HR Manager, or a Medical
  Director account appropriate to the current stage and pass the existing role and
  assignment checks.
- Actionable approve and reject links only preselect the confirmation intent. Rejection still
  requires a note. Informational director submission notices never include decision links.
- Employee receipts contain no request link or decision control and explicitly state that receipt
  is not an approval or rejection.
- Responses are `private, no-store`; no original request reason or Drive link is placed in email.
  The final reviewer note is included only in the applicant's decision update by design.
- `APP_BASE_URL` is the trusted application origin used to construct links. It must match the host
  users open in their browser because `localhost` and a LAN IP do not share authentication cookies.
  Production links must use HTTPS. Local HTTP accepts loopback or RFC1918 private-LAN addresses only
  outside production and must be limited to development/test accounts.

## Operational notes

- Run the Supabase migrations before activating the n8n delivery workflow.
- In **Settings > Workflow & routing**, assign an active Direct Supervisor to each department that
  needs a fallback. The same supervisor may cover several departments. Reassign those departments
  before deactivating or changing that account. Create at least one active HR Manager account.
- Set `SUPABASE_DATABASE_URL`, `APP_BASE_URL`, `N8N_INGESTION_SECRET`, and
  `N8N_NOTIFICATION_SECRET` as encrypted Vercel environment variables. Also set
  `N8N_NOTIFICATION_WEBHOOK_URL` to the active, hosted n8n production URL ending in
  `/webhook/leave-approval-notifications`.
- Create the matching scoped Header Auth credential in n8n; do not paste the secret into workflow
  JSON.
- Select that credential on the **Notification Webhook**, **Claim Email Jobs**, and
  **Acknowledge Delivery** nodes. The webhook accepts only `POST`, uses path
  `leave-approval-notifications`, and responds immediately.
- For local Docker testing, set the complete **Acknowledge Delivery** URL in Expression mode to
  `={{ 'http://host.docker.internal:3000/api/v1/integrations/n8n/notifications/' + $('Expand Claimed Jobs').item.json.id + '/ack' }}`. Paste the entire expression, not prose describing a replacement.
- Gmail delivery is at-least-once if mail succeeds but acknowledgement fails. This is preferable to
  losing a notice, and each event is deduplicated by `event_key`. Verification retries derive the
  same token, so an earlier successfully delivered link remains valid until its fixed expiry.
- Normal delivery is immediate and webhook-driven. Submission does not wait for Gmail, so a
  mail-provider outage does not roll back or lose the request saved in the application. The
  separate **30-Minute Safety Sweep** Schedule Trigger feeds the same claim node only to recover
  durable jobs stranded by a transient webhook or delivery failure; it does not poll every minute.
  Each run claims up to 25 jobs and Gmail retries transient failures three times. Neither successful
  nor failed execution payloads are retained because an error payload could contain a confirmation
  link. Keep node errors/metrics without payload capture for diagnosis.
- Updating department routing does not require importing or publishing a new n8n workflow. The
  existing claim response already carries the authoritative recipient for every queued message.
- Migration 018 does not backfill historical outcomes. Only decisions recorded after it is applied
  generate applicant updates, and the existing generic n8n workflow needs no re-import.
- An email change retargets every queued or leased account-bound approval message to the new
  address and invalidates its old delivery lease. Verification remains pinned to the requested new
  address, while the security alert remains pinned to the former address. Because delivery is
  at-least-once, a worker that fetched a message immediately before the commit can still send that
  one stale copy; it cannot acknowledge that copy as the retargeted delivery.
- Rotating `N8N_NOTIFICATION_SECRET` does not revoke a link that was already delivered: confirmation
  validates its stored hash. However, an unsent or retried verification job derives a different
  token after rotation, which cannot match the existing hash. Explicitly cancel pending email-change
  requests before rotating the secret, then have affected users request a new change afterward.
- Monitor `notification_outbox` rows with `failed` status and n8n error metrics without recording
  claim response bodies or email HTML.
