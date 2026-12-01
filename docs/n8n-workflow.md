# n8n Google Sheets intake workflow

Status: intake and approval-email workflow files are implemented for the Supabase-backed API.
Google credentials, spreadsheet selection, the deployed HTTPS URL, and secrets remain site
configuration.

## Deliverables

- `n8n-local/workflows/leave-requests-google-sheets.json`: importable workflow.
- `n8n-local/workflows/excuse-requests-google-sheets.json`: parallel workflow for the English
  Excuse Request Form.
- `n8n-local/workflows/approval-email-outbox.json`: retry-safe employee receipt and reviewer email
  delivery.
- `n8n-local/code/normalize-leave-request.js`: exact normalization/validation code embedded in the
  workflow.
- `n8n-local/code/normalize-excuse-request.js`: module-free excuse duration, time, and replacement
  normalization embedded in the excuse workflow.
- `n8n-local/code/prepare-signed-request.js`: module-free request serialization code embedded in the
  workflow.
- `n8n-local/reference/form-options.en.tsv`: paste-ready English replacement for the supplied option
  sheet.
- `n8n-local/reference/employees.en.csv`: machine-friendly employee/department mapping.
- `n8n-local/reference/departments.en.csv` and `request-types.en.csv`: canonical option lists.
- `n8n-local/fixtures/google-sheets-trigger.sample.json`: sanitized version of the supplied test
  event. The National/Iqama value is redacted.
- `n8n-local/fixtures/google-sheets-excuse-trigger.sample.json`: synthetic event using the exact
  English excuse-form question headers.

The checked-in roster uses clearly synthetic `Sample` names. Replace those choices with values
from your authorized live employee directory; do not commit a private production roster.

## Recommended English form response headers

```text
Timestamp
Employee Name
Employee Email
Job Title
Direct Supervisor
Leave Category
Reason
Leave Start Date
Leave End Date
Request Type
Start Time
End Time
Document URL
```

The normalizer also accepts legacy headers when they begin with these English labels. This lets the
workflow run before the form columns are renamed.

Both Code nodes are module-free and do not access environment variables. HMAC signing is performed
by n8n's native **Crypto** node using an encrypted credential, so restricted n8n instances can run
the workflow without module or environment access.

## Excuse Request Form workflow

The parallel excuse workflow accepts these existing Google Form response columns (terminal colons
are optional):

```text
Timestamp
Name :
Email Address :
Reason for Excuse Permission :
Excuse hours :
Excuse Date :
Time Out :
Time In :
Availability of a replacement employee :
Job title مسمى الوظيفي
```

For manager-to-director routing, an optional supervisor dropdown can override the department
fallback:

```text
Direct Supervisor Email :
```

Each dropdown option must be the email address of an active manager account. If the question is
absent, blank, or inactive, the application uses the active manager configured for the department
resolved from `Job title مسمى الوظيفي`.

The employee's active roster record is still resolved by email first. A recognized job title also
supplies a safe department fallback for an email that is not yet on the roster. A populated but
unsupported job title fails normalization instead of guessing a route.

### Excuse field mapping and validation

| Google Sheet source                        | Canonical field                            | Rule                                                               |
| ------------------------------------------ | ------------------------------------------ | ------------------------------------------------------------------ |
| `Timestamp`                                | `submittedAt`                              | Interpreted as Asia/Riyadh and normalized to UTC.                  |
| `Name :`                                   | `employeeName`                             | Required; preserved as submitted.                                  |
| `Email Address :`                          | `employeeEmail`                            | Required, lowercased, validated, and matched to the active roster. |
| `Job title مسمى الوظيفي`                   | `departmentCode`, `notes`                  | Maps the job title to the department used for manager routing.     |
| `Direct Supervisor Email :`                | `supervisorEmail`                          | Optional to workflow; recommended as a required form question.     |
| `Reason for Excuse Permission :`           | `reason`                                   | Required private request detail.                                   |
| `Excuse hours :`                           | `leaveType`                                | Maps 30/60/90/120 minutes to stable excuse type codes.             |
| `Excuse Date :`                            | `startDate`, `endDate`                     | One local date; both fields receive the same date.                 |
| `Time Out :`                               | `startTime`                                | Required and normalized to 24-hour `HH:MM`.                        |
| `Time In :`                                | `endTime`                                  | Required, after Time Out, on the same day.                         |
| `Availability of a replacement employee :` | `replacementAvailability`, optional detail | `yes`, `no`, or a nonblank custom Other response.                  |

The selected duration must exactly equal the interval between Time Out and Time In. For example,
`1 hour & 30 minutes`, `10:15 AM`, and `11:45 AM` is valid; changing Time In to `11:30 AM` fails the
n8n execution before an API request is made. Overnight excuses are rejected.

| Form option           | Code                 | Minutes |
| --------------------- | -------------------- | ------- |
| `30 minute`           | `excuse_30_minutes`  | 30      |
| `1 hour`              | `excuse_60_minutes`  | 60      |
| `1 hour & 30 minutes` | `excuse_90_minutes`  | 90      |
| `2 hours`             | `excuse_120_minutes` | 120     |

The workflow posts `requestKind: "excuse"`, `leaveCategory: "Excuse"`, and
`source: "google_forms_excuse"` to `POST /api/v1/excuse-requests`. It reuses the exact signer and
`N8N_INGESTION_SECRET` credential used by leave intake. Its external request ID has a separate
`google-forms-excuse:` prefix, so retries cannot collide with leave-form rows.

### Import the excuse workflow

1. In n8n, choose **Import from File** and select
   `n8n-local/workflows/excuse-requests-google-sheets.json`.
2. In **Google Sheets Trigger**, select the credential, spreadsheet, and response sheet linked to
   the Excuse Request Form.
3. Test **Normalize & Validate Excuse** with
   `n8n-local/fixtures/google-sheets-excuse-trigger.sample.json`.
4. In **HMAC SHA-256**, select the same Crypto credential used by the leave workflow.
5. In **POST Excuse Request**, replace `https://leave-workspace.example.com` with the deployed HTTPS
   application origin. For local Docker Desktop testing only, use
   `http://host.docker.internal:3000/api/v1/excuse-requests`.
6. Publish only after one synthetic request completes the full manager-to-director lifecycle.

## Field mapping

| Google Sheet source                            | Canonical field                             | Rule                                                           |
| ---------------------------------------------- | ------------------------------------------- | -------------------------------------------------------------- |
| `Timestamp`                                    | `submittedAt`                               | Interpreted as Asia/Riyadh and normalized to UTC.              |
| `Employee Name` / current employee-name header | `employeeName`                              | Required.                                                      |
| `Employee Email` / current email header        | `employeeEmail`                             | Lowercased and validated.                                      |
| `National / Iqama No.`                         | none                                        | Deliberately discarded; never sent to the API.                 |
| `Job Title`                                    | department inference and non-sensitive note | `Dental Lab` maps to `laboratory`.                             |
| `Direct Supervisor`                            | `supervisorEmail`                           | Lowercased email; optional, but used for two-stage assignment. |
| `Leave Category` or current `Leave Type`       | `leaveCategory`                             | Example: `Sick Leave`; separate from request duration.         |
| `Reason` / `Reason to Leave`                   | `reason`                                    | Required.                                                      |
| `Leave Start Date`                             | `startDate`                                 | `M/D/YYYY` becomes ISO `YYYY-MM-DD`.                           |
| `Leave End Date`                               | `endDate`                                   | Must be on or after the start date.                            |
| `Request Type` / `Status`                      | `leaveType`                                 | Maps the five English request-type choices to stable codes.    |
| `Start Time`, `End Time`                       | `startTime`, `endTime`                      | Required for timed permissions until shift rules exist.        |
| `Document URL` / upload field                  | `documentUrl`                               | HTTPS Drive/Docs link only; the workflow never downloads it.   |

If `Request Type` is absent but a valid date range exists, the workflow infers `full_day`. This is
why the supplied `Sick Leave` test event is valid: `Sick Leave` is the category and the date range
implies a full-day request.

## Department resolution

Resolution order:

1. Explicit `Department` value.
2. Exact English employee-name mapping.
3. Job-title mapping.
4. Fail the execution with an actionable error.

The sample employee is in the supplied placeholder roster, and `Dental Lab` also resolves it to
`laboratory`. Add or correct employee mappings before production activation.

## Stable retry identity

The workflow uses `row_number` when the trigger supplies it. Otherwise it fingerprints:

```text
sample-leave-form | Timestamp | Employee Email | Start Date | End Date
```

`sample-leave-form` is a fixed, non-secret source identifier near the top of the Normalize code.
Change it before first use if this workflow is copied for a different form. A native immutable
Google Form response ID would be preferable if one becomes available.

## Import and configuration

1. Keep a random 32+ character `N8N_INGESTION_SECRET` in the application's ignored `.env`.
2. In n8n, create a **Crypto** credential named `Leave Request HMAC` and put that same value in its
   **HMAC Secret** field.
3. Start n8n using the commands in `docs/n8n-local.md`.
4. In n8n, choose **Import from File** and select
   `n8n-local/workflows/leave-requests-google-sheets.json`.
5. Open **Google Sheets Trigger**, select your existing Google credential, spreadsheet, and response
   sheet.
6. Test **Normalize & Validate** with the provided fixture or a sanitized real row.
7. Open **HMAC SHA-256** and select the `Leave Request HMAC` Crypto credential.
8. Replace the `https://leave-workspace.example.com` origin in **POST Leave
   Request** with the deployed `APP_BASE_URL`. For local Docker Desktop testing
   only, use
   `http://host.docker.internal:3000/api/v1/leave-requests`.
9. Publish the updated workflow, submit one controlled request through the selected approval mode,
   and only then resume normal intake.

If you prefer to retain your existing trigger workflow, import this workflow and copy the four nodes
after **Google Sheets Trigger** into it.

## Error and retry behavior

- Validation errors throw before any HTTP request and remain visible in the n8n execution.
- The HTTP node retries up to three times with a three-second delay.
- The API's idempotency constraint makes network retries safe.
- A non-2xx API response fails the execution and retains the error response for diagnosis.
- Configure a separate n8n Error Workflow for notifications before production use.

## Remaining site configuration

- Timed permissions need `Start Time` and `End Time`, or confirmed clinic shift start/end times.
- Employee transliterations and any new employee mappings need confirmation.
- The Google credential and exact spreadsheet/sheet IDs remain local n8n configuration.
- Republish the supplied workflow after this Phase 5 update so `supervisorEmail` is sent.

## Account, employee, manager, and director emails

Email is delivered by a second workflow, not directly after the Google Sheets trigger. The app
writes notification jobs in the same Supabase transaction that stores the request or creates an
approval stage. This preserves the existing application workflow while adding email on top of it:
the form intake succeeds once the request and outbox jobs are committed, then the app sends a
best-effort authenticated POST to the n8n webhook to wake the email worker. A temporary Gmail or
n8n outage therefore cannot undo the saved request; its durable outbox jobs remain available for a
later webhook execution.

For the three-stage workflow, a normal submission produces:

- one non-actionable receipt to the employee email submitted with the form;
- one actionable email for the active Direct Supervisor whose email was selected in the form; and
- one informational email for every active director at the same time.

The first director email has **Open secure details** only. It cannot approve or reject while the
supervisor stage is pending. After supervisor approval, active HR Managers receive actionable
balance-review email. After HR approval, every active Medical Director receives an actionable
final-review email. If the form email does not match an active Direct Supervisor, directors receive
the existing assignment-required notice instead of a duplicate informational message.

1. Generate a different random 32+ character `N8N_NOTIFICATION_SECRET`. Store it in Vercel and do
   not reuse `N8N_INGESTION_SECRET`.
2. Set `APP_BASE_URL` in Vercel to the deployed HTTPS origin, without a private LAN hostname.
3. In n8n, create an **HTTP Header Auth** credential:
   - Name: `Authorization`
   - Value: `Bearer <the N8N_NOTIFICATION_SECRET value>`
4. Import `n8n-local/workflows/approval-email-outbox.json`.
5. In **Notification Webhook**, select that same Header Auth credential. Keep method **POST**, path
   `leave-approval-notifications`, and response **Immediately** (`onReceived`). Its production URL
   is `https://<your-n8n-origin>/webhook/leave-approval-notifications` after activation. Keep the
   separate **30-Minute Safety Sweep** connected to **Claim Email Jobs**; it is a recovery path, not
   the normal delivery trigger.
6. Set the application's server-only `N8N_NOTIFICATION_WEBHOOK_URL` to that production URL. For a
   local app and local n8n test, use
   `http://localhost:5678/webhook/leave-approval-notifications`; Vercel requires a reachable hosted
   HTTPS n8n URL. Restart or redeploy the app after changing it.
7. Select the same Header Auth credential in both HTTP nodes. For local Docker testing, set the
   complete **Claim Email Jobs** URL to
   `http://host.docker.internal:3000/api/v1/integrations/n8n/notifications/claim`. Set the complete
   **Acknowledge Delivery** URL field to **Expression** mode and paste this exact expression (do not
   paste replacement instructions into the field):

   ```text
   ={{ 'http://host.docker.internal:3000/api/v1/integrations/n8n/notifications/' + $('Expand Claimed Jobs').item.json.id + '/ack' }}
   ```

   For deployment, use the same two complete paths with the deployed HTTPS application origin.

8. In **Send Approval Email**, select the sending Google Workspace/Gmail credential. Keep both
   successful and failed execution-data retention set to **none**: account verification HTML
   contains a short-lived security link and must not be saved in n8n execution history.
9. Use n8n's **Listen for test event** and submit one authenticated POST to the displayed test URL.
   An empty outbox is a successful test and sends no messages.
10. Activate the workflow, then submit one placeholder request whose employee email is a controlled
    test inbox and whose selected supervisor email belongs to an active Direct Supervisor account.
    Confirm the employee receives a link-free receipt, the supervisor receives action links, and
    the director receives a details-only submission notice. Confirm coverage as the supervisor,
    verify the balance as HR, then complete the final Medical Director approval.

Normal request and account email delivery is immediate and webhook-driven: each transition that
queues mail wakes n8n, the webhook responds immediately, and Gmail delivery continues inside that
execution. A separate Schedule Trigger runs once every 30 minutes as both the birthday-calendar
tick and a safety sweep for durable jobs stranded by a transient webhook, application, n8n, or
mail-delivery failure. It does not poll every minute. Both triggers feed the same authenticated claim path, which safely leases up to 25
current messages; Gmail retries transient delivery errors up to three times. Neither successful nor
failed execution payloads are retained because account verification links can appear in claimed
HTML. Use payload-free node/error metrics for troubleshooting.

The same webhook and outbox deliver signed-in account email changes. Starting a change queues a
30-minute confirmation message to the new address. Its URL is
`/confirm-email#token=...`, so the token does not enter HTTP request or referrer logs. The app stores
only the token hash and re-derives the same token across delivery retries. After same-account
confirmation, a separate message without any token or link is sent to the former address. Test this
with controlled old/new inboxes before production; do not pin claim output while testing.

An actionable review email contains three authenticated links:

- **Review approval** opens `/requests?id=...&intent=approve`.
- **Review rejection** opens `/requests?id=...&intent=reject` and the UI requires a rejection note.
- **Open secure details** opens the same request without preselecting an action.

All links use `GET` only to display the login-backed confirmation screen. They never record a
decision. The existing request-action `POST` remains the only decision path, so forwarded links and
automated email link scanners cannot approve or reject a request.

The initial director submission notice contains only **Open secure
details**. Its database event type is `director_submission_notice`; the later actionable final-stage
message remains `director_review`.

The claim is leased for five minutes. Gmail success is acknowledged with the lease token; an
unacknowledged job becomes available for retry. Delivery is therefore at-least-once in the rare case
where Gmail succeeds but acknowledgement repeatedly fails. The unique outbox event key prevents
normal duplicate notifications for the original employee receipt and each workflow stage.

Only an active account can receive a notification. The submitted supervisor email must match the
assigned active Direct Supervisor account for first-stage action links to be created. Missing or
unassigned supervisors create assignment-required notices for active directors
instead.
