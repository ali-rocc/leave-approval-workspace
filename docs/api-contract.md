# Ingestion API contract

Status: implemented for the signed Supabase Postgres ingestion endpoint.

## Request

`POST /api/v1/leave-requests`

```json
{
  "externalRequestId": "spreadsheet-id:form-responses-1:42",
  "employeeName": "Sample Laboratory Alpha",
  "employeeEmail": "laboratory.alpha@example.test",
  "supervisorEmail": "manager.alpha@example.test",
  "departmentCode": "it",
  "leaveType": "full_day",
  "leaveCategory": "Sick Leave",
  "startDate": "2026-08-10",
  "endDate": "2026-08-14",
  "startTime": null,
  "endTime": null,
  "reason": "Annual leave",
  "notes": "",
  "documentUrl": "https://drive.google.com/open?id=example",
  "source": "google_forms",
  "submittedAt": "2026-07-22T10:30:00+03:00"
}
```

Unknown fields are rejected. `supervisorEmail` is optional and normalized to lowercase. In either
workflow mode, the server first tries to match it to an active manager account and then falls back
to the active manager assigned to the resolved department. If neither route resolves, intake still
succeeds and the request remains unassigned for a director. `status`, `approvalMode`,
`approvalCycle`, and `version` are not intake fields. The server creates a request as `pending` and
snapshots both the current approval mode and resolved manager for that approval cycle.

Dates use `YYYY-MM-DD` and form an inclusive range. Times use 24-hour `HH:MM`. Both times must be
present or both null. A timed permission must be a single date with its end after its start. The API
also checks the selected active leave type's stored timing/duration rule.

`departmentCode` and `leaveType` are stable configuration codes, not editable display names.
`submittedAt` must include `Z` or a numeric UTC offset and is normalized to UTC.

`leaveType` describes duration/shift behavior (`full_day` or a permission code).
`leaveCategory` describes the HR category supplied by the form, such as `Sick Leave`. These fields
must not be conflated. `documentUrl` is optional sensitive intake metadata and must not be included in
the public calendar read model.

The server resolves the display label to a stable category code. `Annual Leave`
resolves to `annual_leave`, requires a linked active roster employee and the
`full_day` leave type, and snapshots the chargeable work dates during intake.
Regular employees use the Saturday-through-Thursday clinic workweek; doctors
use their saved weekly or alternating attendance schedule.

## Timed excuse request

`POST /api/v1/excuse-requests` uses the same HMAC headers, idempotency rules, approval-mode snapshot,
and response envelope as leave intake. Its strict payload is:

```json
{
  "externalRequestId": "google-forms-excuse:sample-row-42",
  "requestKind": "excuse",
  "employeeName": "Dr. Sample Alpha",
  "employeeEmail": "doctor.alpha@example.test",
  "supervisorEmail": "manager.alpha@example.test",
  "leaveType": "excuse_60_minutes",
  "leaveCategory": "Excuse",
  "startDate": "2026-08-10",
  "endDate": "2026-08-10",
  "startTime": "09:00",
  "endTime": "10:00",
  "reason": "Scheduled appointment",
  "notes": "",
  "documentUrl": "https://drive.google.com/file/d/example/view",
  "replacementAvailability": "yes",
  "source": "google_forms_excuse",
  "submittedAt": "2026-08-01T10:30:00+03:00"
}
```

Allowed excuse types are `excuse_30_minutes`, `excuse_60_minutes`, `excuse_90_minutes`, and
`excuse_120_minutes`. The date must be the same in both date fields, both times are required, and
their interval must exactly match the selected type. `replacementAvailability` is `yes`, `no`, or
`other`. An `other` value requires a nonblank `replacementDetails` field; details are forbidden for
`yes` and `no`. The optional `documentUrl` may be an HTTPS link on `drive.google.com` or
`docs.google.com`, as returned by a Google Forms file-upload question. Reviewers can open supporting
documents from request details; Google Drive sharing permissions still apply.

`departmentCode` may be supplied as a fallback, but the normal path resolves an active employee and
department from the exact roster email. If neither resolution path succeeds, the endpoint returns
`422 UNKNOWN_EMPLOYEE`. A missing or unmatched optional `supervisorEmail` uses the resolved
department's active manager assignment. If that fallback is also unavailable, the request enters
the director-visible unassigned queue.

`requestKind` is present in the calendar and queue summary models. Replacement availability and
details are private and are returned only by the authorized request-detail API, never by calendar
reads or email notifications.

## Authentication headers

Required headers:

```text
Content-Type: application/json
X-Leave-Timestamp: 2026-07-22T10:30:05+03:00
X-Leave-Signature: sha256=<lowercase hex HMAC>
```

The signature input is the exact UTF-8 string
`<X-Leave-Timestamp>.<raw request body>`. The server will reject stale timestamps and compare the
signature in constant time. The secret is stored in n8n credentials/environment and
`N8N_INGESTION_SECRET` on the app server. This HMAC authentication is independent from browser
login sessions; n8n never receives an account password or browser cookie.

## Success and idempotency

- `201 Created`: new request stored with `status: "pending"`.
- `200 OK`: exact retry; returns the previously stored request with `idempotentReplay: true`.
- `409 Conflict`: `(source, externalRequestId)` already exists with different canonical content.

The server computes a SHA-256 hash from a stable canonical representation of the validated payload;
n8n does not supply or choose the hash.

## Error envelope

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Request body is invalid",
    "details": [
      { "field": "endDate", "message": "endDate must be on or after startDate" }
    ],
    "requestId": "generated-correlation-id"
  }
}
```

Expected statuses:

| HTTP | Code                               | Meaning                                                       |
| ---- | ---------------------------------- | ------------------------------------------------------------- |
| 400  | `INVALID_JSON`                     | Body is not valid JSON.                                       |
| 401  | `INVALID_SIGNATURE`                | Missing, stale, or invalid request signature.                 |
| 409  | `IDEMPOTENCY_CONFLICT`             | External ID was reused for different content.                 |
| 422  | `VALIDATION_FAILED`                | Shape or date/time rule failed.                               |
| 422  | `UNKNOWN_DEPARTMENT`               | Department code is missing or inactive.                       |
| 422  | `UNKNOWN_EMPLOYEE`                 | Excuse email is not in the active roster and has no fallback. |
| 422  | `UNKNOWN_LEAVE_TYPE`               | Leave-type code is missing or inactive.                       |
| 422  | `ANNUAL_LEAVE_REQUIRES_FULL_DAY`   | Annual leave used a timed leave type.                         |
| 422  | `ANNUAL_LEAVE_SCHEDULE_REQUIRED`   | A matched doctor has no usable saved schedule.                |
| 422  | `ANNUAL_LEAVE_HAS_NO_WORKING_DAYS` | The range has no chargeable scheduled dates.                  |
| 429  | `RATE_LIMITED`                     | Request rate exceeded the configured limit.                   |
| 500  | `INTERNAL_ERROR`                   | Unexpected failure; private details are logged, not returned. |

## Authenticated browser APIs

All APIs below require the 12-hour `HttpOnly` session cookie and return `Cache-Control: private,
no-store`. Browser mutations also require a matching same-origin `Origin` header.

| Endpoint                                                     | Access                               | Purpose                                    |
| ------------------------------------------------------------ | ------------------------------------ | ------------------------------------------ |
| `POST /api/v1/auth/login`                                    | Public                               | Start an application session.              |
| `POST /api/v1/auth/logout`                                   | Signed in                            | Revoke the current session.                |
| `GET /api/v1/auth/session`                                   | Signed in                            | Read the current account/session.          |
| `POST /api/v1/auth/change-password`                          | Signed in                            | Replace a password and rotate the session. |
| `POST /api/v1/auth/change-email/request`                     | Signed in                            | Verify password and email a one-time link. |
| `POST /api/v1/auth/change-email/confirm`                     | Signed in                            | Confirm the new email and revoke sessions. |
| `GET /api/v1/requests`                                       | Manager, director                    | Action-needed or all/history queue.        |
| `GET /api/v1/requests/:id`                                   | Authorized supervisor/HR/director    | Private detail and audit timeline.         |
| `POST /api/v1/requests/:id/actions`                          | Current-stage supervisor/HR/director | Review, decide, cancel, or reopen.         |
| `PATCH /api/v1/requests/:id/assignment`                      | Director                             | Assign a pending manager-stage request.    |
| `PATCH /api/v1/requests/:id/dates`                           | Director                             | Audit and apply revised leave dates.       |
| `GET/PATCH /api/v1/settings/workflow`                        | Director                             | Read or select the global intake mode.     |
| `GET /api/v1/settings/department-managers`                   | Director                             | Read department fallback routing.          |
| `PATCH /api/v1/settings/department-managers/:departmentCode` | Director                             | Save one versioned manager assignment.     |
| `GET /api/v1/annual-leave/balances`                          | Manager, director                    | List yearly employee balances.             |
| `GET /api/v1/annual-leave/balances/:employeeId`              | Manager, director                    | Read one balance and immutable ledger.     |
| `POST /api/v1/annual-leave/balances/:employeeId/adjustments` | Director                             | Add a noted signed balance adjustment.     |
| `GET/POST /api/v1/users`                                     | Director                             | List or create application accounts.       |
| `PATCH /api/v1/users/:id`                                    | Director                             | Change name, role, or active state.        |
| `POST /api/v1/users/:id/reset-password`                      | Director                             | Set a forced-change temporary password.    |
| `POST /api/v1/users/:id/revoke-sessions`                     | Director                             | Revoke all sessions for an account.        |

Workflow mutations require the request's current integer `version`. A stale value returns `409`.
Invalid or missing required action notes return `422`; role or request-scope violations return
`403`.

Final annual approval may also return `422 INSUFFICIENT_ANNUAL_LEAVE` with
the requested and available days for each affected year. An overlapping date
already charged by another approved annual request returns
`409 ANNUAL_LEAVE_OVERLAP`. These failures do not change the request version,
status, approval history, account, or ledger.

Email-change initiation accepts `{ "currentPassword": "...", "newEmail":
"..." }` and returns `202` with the normalized pending address and 30-minute
expiry. Confirmation accepts the 43-character opaque token from the
`/confirm-email#token=...` link. A successful confirmation atomically changes
the account email, revokes all sessions, and returns `200`; the browser must
sign in again with the new address. Known disposable domains return `422`.
Initiation is limited to five attempts per hour; confirmation is independently
limited to ten attempts per 15 minutes. Rate limits return generic `429`
responses with `Retry-After`.

Director date corrections use `PATCH /api/v1/requests/:id/dates` with the
current optimistic-lock version and a required audit note:

```json
{
  "startDate": "2026-08-01",
  "endDate": "2026-08-07",
  "note": "Employee returned to work earlier than expected",
  "version": 3
}
```

Only pending or approved leave requests can be corrected; timed excuses and
terminal rejected/cancelled history cannot. The correction creates a new
approval cycle and an immutable old/new date audit entry. Pending requests
restart their snapshotted review workflow. For approved annual leave, the old
deduction is restored and the revised scheduled-day deduction is validated and
written in the same transaction. A stale version, overlap, missing doctor
schedule, empty working-day range, or insufficient balance leaves every date,
snapshot, ledger, and audit record unchanged.

## Scoped n8n notification APIs

These server-to-server endpoints use `Authorization: Bearer <N8N_NOTIFICATION_SECRET>`. This is a
different secret and scope from intake signing. They expose rendered notification content but do
not expose or perform approval actions.

| Endpoint                                              | Purpose                                |
| ----------------------------------------------------- | -------------------------------------- |
| `POST /api/v1/integrations/n8n/notifications/claim`   | Lease up to 25 current outbox jobs.    |
| `POST /api/v1/integrations/n8n/notifications/:id/ack` | Mark the matching delivery lease sent. |

Claim body:

```json
{ "limit": 10, "leaseSeconds": 300, "workerId": "n8n-email-delivery" }
```

Each returned job includes only the fields n8n needs: recipient, event type, subject, rendered
HTML/text, delivery id, and lease token. Approval HTML contains browser `GET` links to
`/requests?id=...` with optional `intent=approve|reject`; opening one never mutates request state.
Account-verification HTML contains `/confirm-email#token=...`. The token is not returned as a
standalone field, and the email-change request id, derivation inputs, and stored hash are omitted.
The former-address security alert contains no token or link. Email content intentionally excludes
leave reasons, notes, employee email, and document URLs.

Acknowledgement body:

```json
{ "leaseToken": "uuid", "providerMessageId": "optional-provider-id" }
```

Acknowledgement is idempotent for an already-sent job with the same lease. A stale lease returns
`409`; invalid data returns `422`; a temporary database failure returns `503`.

## Employee Excel export

Directors and HR managers can download a workbook from `GET /api/v1/employees/:id/export`.
Use `POST /api/v1/employees/export` with `{ "employeeIds": ["employee-id"] }`
for a selection or `{ "all": true }` for the full registry. The bulk endpoint also
checks the request origin.

Exports return a private, non-cacheable `.xlsx` attachment with employee details
and leave and excuse history linked by employee ID. Employee-entered text is
stored as text, including values that begin with a formula character.
