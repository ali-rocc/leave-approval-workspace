# Connect the new Supabase test copy

> Advanced maintenance workflow. For a fresh checkout, start with the isolated
> [demo in the README](../README.md#try-it-locally). These procedures require
> separately configured service accounts and, where stated, your own private exports.
> Private exports and generated credentials are intentionally not included.

This optional workflow creates an isolated hosted test copy. Project references
shown below are synthetic. Configure your own distinct source and test projects.
No existing hosted deployment or customer dataset is included or assumed.

Use the private `.env.supabase-test` file for the new project. Keep `.env.local`
(production) and `.env.development` (the Docker demo on port 3000) unchanged.
The new app will run separately at **http://127.0.0.1:3001**.

## 1. Find the new database connection

1. Open the **new** project in the Supabase dashboard.
2. Click **Connect** near the top of the project screen.
3. Choose the **URI** format and **Session pooler** method. Its port is **5432**.
4. Copy the PostgreSQL URI into `SUPABASE_TEST_DATABASE_URL` in `.env.supabase-test`,
   between the existing single quotes. Leave `[YOUR-PASSWORD]` in that URI.
5. Enter the **new project's database password** between the single quotes for
   `SUPABASE_TEST_DATABASE_PASSWORD`. This is the password chosen when creating
   the project, not a Supabase account password, anon key or service-role key.

The `https://PROJECT.supabase.co` address identifies the project but is not the
PostgreSQL connection string this app needs. If the database password is forgotten,
reset it only in the **new project's** Database Settings.

## 2. Download the SSL certificate

In the new project's **Database Settings → SSL Configuration**, choose
**Download certificate**. Save the downloaded PEM certificate as
`.local-development/supabase-test-ca.crt`. If it is already saved elsewhere, put
its full Windows path in `SUPABASE_TEST_CA_FILE` instead; for example:

```dotenv
SUPABASE_TEST_CA_FILE='C:\Users\YourName\Downloads\prod-ca-2021.crt'
```

This setting contains a **file path**, not the certificate text or its base64
contents. An authentication error with code `28P01` means the database rejected
the password; update `SUPABASE_TEST_DATABASE_PASSWORD` with the new project's
database password and run the connection check again.

The downloaded certificate filename may contain `prod`; the project it was
downloaded from is what matters. The helper converts it to the app's base64
setting automatically and keeps TLS verification enabled.

Supabase documents the [connection methods and certificate settings](https://supabase.com/docs/guides/database/connecting-to-postgres).

## 3. Verify and copy

The following commands explicitly use `.env.supabase-test`. Credentials are read
from the files, not pasted into terminal commands. The first two commands only
inspect metadata:

```powershell
node scripts/check-supabase-test.mjs
node scripts/copy-production-to-supabase-test.mjs
```

The copy command verifies that the source and target project IDs differ and that
the target has no application tables. To copy into that verified empty target:

```powershell
node scripts/copy-production-to-supabase-test.mjs --copy
```

It uses a consistent read-only source snapshot and PostgreSQL 17 tools in Docker.
The restore runs as one transaction, without dropping existing schemas or tables.
The helper copies the app's `public` schema, records, constraints, functions,
triggers, grants and RLS, together with `supabase_migrations` history. It verifies
row counts and content checksums before making the copy ready for test use.
Private backup files stay under the ignored `.local-backups` directory.

The restore retains the new project's `supabase_admin` default privileges;
Supabase does not allow the project `postgres` user to change those managed
defaults. Application object grants are still restored. See Supabase's
[managed default privileges explanation](https://supabase.com/kb/troubleshooting/cant-change-the-default-privileges-of-supabase_admin-in-the-public-schema-448af9).

The app uses its own `public.users` accounts. Existing account password hashes
are copied, but active browser sessions are omitted. On the new copy only,
pending email-change requests and old unsent notification jobs are cancelled.
Sent-mail history remains available. The isolated test stack has no Gmail worker;
notification wakeups reach an isolated capture worker and Mailpit. Every delivery
address is rewritten to `capture+JOB_ID@supabase-test.invalid`.

This copies the application database, not Supabase Storage files, Edge Functions
or project-wide API settings. Existing external document links remain references
to their original files. Supabase's [backup and restore guide](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore)
explains direct/session connections and preservation of migration history.

## 4. Upgrade only the copy for the current demo app

The production metadata checked on November 17, 2026 records migrations through 021. The current app also expects the category catalog and durable-intake changes
in migrations 022–026. The dedicated helper reviews/applies only those five:

```powershell
node scripts/upgrade-supabase-test.mjs
node scripts/upgrade-supabase-test.mjs --apply
node scripts/bootstrap-supabase-test-user.mjs
node scripts/prepare-supabase-test-app.mjs
docker compose -f compose.supabase-test.yaml up -d --build --wait
```

Migration 023 updates category names, colors and planning limits and makes legacy
Permission/Other choices inactive; it retains their historical foreign keys.
Migrations 024–026 add durable intake. These changes are applied to the copy only.
The helper records applied versions in the **test database's** migration history.

The runtime file is generated under `.local-development/supabase-test/`. The
app, backup and restore use session-pooler port **5432**. The persistent Docker
app keeps up to four connections. Session mode supports the concurrent reads
used to load pages; shared transaction mode does not support postgres.js query
pipelining and can leave requests waiting indefinitely. Production's existing
transaction-pooler configuration is unchanged.

## 5. Test the feature

Open **http://127.0.0.1:3001**. The existing demo remains on port 3000.
The separate test Director's login is saved privately in
`.local-development/supabase-test/login.txt`.

To run the automated checks against the running test app:

```powershell
node scripts/smoke-supabase-test.mjs
```

The script verifies the app's target project before making requests. It creates
temporary categories and departments, checks settings, supervisor routing and
employee/registry choices, then removes those temporary records. It verifies
that copied employees, requests and balance records remain unchanged. Results
are saved privately in `.local-development/supabase-test/smoke-report.json`.

1. Sign in using an account from the copied app database or the separate test
   account created during verification. A Supabase dashboard login is not an app
   login.
2. Confirm the copied employee directory, requests and balances are present.
3. In **Settings → Leave categories**, create a test category.
4. In **Settings → Department limits**, create a test department.
5. Assign its supervisor in **Workflow & routing**, then add test employees.
6. Verify leave/excuse intake, approval routing, calendar display and balances
   with synthetic requests. The existing development form is now connected through
   separate TEST workflows, as described below. Test Gmail delivery stays disabled.

### Google Form responses and Submission issues on port 3001

Connected on November 17, 2026. The database copy initially had no registered
intake source, while the existing DEV workflow still sent responses to port 3000.
That is why new responses did not appear in the separate test app.

Two additional workflows are published in the existing local n8n on port 5679:

- [TEST - Supabase - Unified Leave + Excuse Intake](http://localhost:5679/workflow/SupabaseTestIntakeV2)
- [TEST - Supabase - Recover Saved Submissions](http://localhost:5679/workflow/SupabaseTestRecoveryV2)

The test intake reuses the development workflow's Google Sheets connection and
selected response worksheet. It preserves the leave/excuse branches and saved
row checkpoint, uses a separate test signing credential, and sends to
`http://host.docker.internal:3001/api/v1/integrations/n8n/intake/submissions`.
The test database registers `supabase-test-unified-form` in trigger mode with
the existing DMY date setting. The recovery workflow retries saved technical
failures every minute. Both save successful and failed executions.

1. Submit a **new response** through the same form selected in the development
   Google Sheets Trigger. Editing an existing response row does not trigger this
   row-added workflow.
2. Wait about one minute for polling.
3. Open http://127.0.0.1:3001/submissions and refresh. Invalid responses appear
   under **Open**; valid responses enter the approval flow and are visible under
   **Processed** or **All**.
4. To investigate a missing response, open the **TEST - Supabase** intake above
   and select **Executions**. The DEV workflow's executions belong to port 3000.

Earlier responses and issues in the Docker demo were not backfilled into this
test database. The saved checkpoint avoids importing the old sheet again.
The existing DEV intake still targets port 3000. Its local Gmail delivery workflow
(`DevGmailEmailV2`) is now **unpublished** so using the shared test form cannot
send real email through that older demo. Its definition and Google credentials
are preserved. Keep it unpublished while testing; its outbox can accumulate
unsent jobs. The new test app captures notifications in Mailpit. Production
workflows, application settings and database were not changed.

For a fresh test installation, first review the plan, then apply it once:

```powershell
node scripts/connect-supabase-test-intake.mjs
node scripts/connect-supabase-test-intake.mjs --apply
```

This helper verifies the test project, port bindings, isolated Mailpit notification
delivery, source metadata and saved checkpoint. It refuses to overwrite existing
test workflows, backs up the existing workflow definitions privately, and uses
n8n's import/publish commands. The installed n8n 2.31.5 requires a brief local
restart after CLI publication. See [n8n's CLI documentation](https://docs.n8n.io/hosting/cli-commands/).

To check receipt and issue handling without writing a Google Form response:

```powershell
node scripts/smoke-supabase-test-intake.mjs
```

This sends a deliberately invalid synthetic response from the n8n container,
checks issue listing, summary counts, replay deduplication and correction, then
verifies that HR and director alerts arrive in Mailpit with rewritten recipients,
then dismisses the issue while retaining its audit history. It creates no leave
request and delivers no external email. The private report is
`.local-development/supabase-test/intake-smoke-report.json`. It tests the intake
API from n8n's network; it does not submit a response to Google Forms.

### Correct a submission and inspect its test emails

1. Refresh [Submission issues](http://127.0.0.1:3001/submissions), then select an
   unresolved submission. Click a field name in the issue summary to jump to it.
2. Under **Employee**, correct the email or use **Use roster email** when an
   employee was matched. Choose a department by name. Confirm a different email
   only after checking it with the employee.
3. Under **Leave details** or **Excuse details**, use the date/time pickers and
   category/duration dropdowns. Only relevant fields are shown; optional details
   are collapsed unless they contain an error.
4. Click **Save and check again**. Untouched answers remain unchanged. A history
   note describing the changed fields is added automatically; an extra note is
   optional. **Reset changes** restores the currently saved answers.
5. Open **Retry or dismiss this submission** for those actions. Retry uses the
   saved answers and is disabled while unsaved edits exist. Dismiss requires an
   explanatory note and preserves the history.
6. Open [Mailpit](http://127.0.0.1:8026) or click **Open Mailpit** above the list.
   Each captured message shows its intended recipient in a test banner, but its
   actual delivery address ends in `@supabase-test.invalid`.

An invalid applicant email does **not** prevent HR and director alerts. Those
alerts are queued independently. The old test configuration discarded wakeups,
so the messages stayed queued. The new worker uses the existing claim/ack API,
checks every ten seconds as well as on wakeup, and marks a message sent only
once Mailpit stores it. In this test app, **Captured in Mailpit** means local
capture, never delivery to the intended person's real inbox.

The Mailpit and capture-worker containers share an internal Docker network with
no external route. Neither has Gmail credentials or an SMTP relay configured.
Mailpit has a persistent Docker volume and only its web UI is published, at
`127.0.0.1:8026`; the original demo's Mailpit remains on port 8025. The worker
uses [Mailpit's local send API](https://mailpit.axllent.org/docs/configuration/http/).
No database migration is needed for this editor or capture setup.

If rebuilding this test stack later, regenerate its two private runtime files:

```powershell
node scripts/prepare-supabase-test-app.mjs
docker compose -f compose.supabase-test.yaml up -d --build --wait
```

### Change an employee's department in the test app

On port **3001**, open **Settings → Employees → Edit details**, choose a
**Department** (for example Reception → HR), and click **Save details**.
Refresh an already-open page after rebuilding the app to load the new editor.

The edit changes the existing employee's primary department. It removes the old
primary membership, retains unrelated secondary memberships, recalculates
staffing counts, and records before/after details in the roster audit. Existing
requests keep their department and approval routing; employee IDs, account
permissions and leave/excuse balances are preserved. Older unlinked requests
are linked to the existing employee before the transfer when the roster can
resolve them. No schema migration is required.

Transfers involving **Doctors** are excluded from this editor because their
attendance schedules and leave rules need separate review. Other active
departments, including newly created ones, are available. Duplicate names in
the target department and outdated edits are rejected.

The runtime preparation helper enables `ENABLE_EMPLOYEE_DEPARTMENT_EDITING`
only for this test stack. Both the editor and the API check that the flag is on
and the database connection identifies the configured test project, distinct
from the protected source. Production and the original demo are not deployed
or reconfigured by this feature.

To verify the deployed feature:

```powershell
node scripts/smoke-employee-department-test.mjs
```

This checks Reception → HR with synthetic employees, a secondary membership,
balance preservation, staffing counts, audit records, conflicts and invalid
transfers. It removes the synthetic employees and their unused balance accounts;
immutable test audit events remain. The private result is saved to
`.local-development/supabase-test/employee-department-report.json`.

Verified November 17, 2026: 69 focused tests, type checking, lint and the Docker
build passed. The live test API passed the transfer and preservation checks
above. Browser automation was unavailable, so a browser click-through was not
performed. The original demo on port 3000 and n8n on port 5679 remained healthy.

### Approve selected requests and use Review later (test only)

Open **http://127.0.0.1:3001/requests** and refresh after the test app update.

1. Open **Action needed** to see requests awaiting your approval. Filter by
   employee, department, request type, leave category, stage or date range.
   Date filters include requests that overlap the selected range.
2. Tick individual requests, use **Select this page**, or **Select all matching
   pending requests** to select matches across every page. Changing filters
   clears the selection. The selected IDs and versions are fixed at selection
   time; newly arriving requests are not silently added.
3. Click **Approve selected**, review the employee names and dates, tick the
   confirmation and submit. Supervisors must confirm coverage and HR must
   verify balances. Directors record final approval only after both stages.
   Each request retains its usual balance, overlap, permission and version
   checks. Results identify successes and failures individually; a failure
   does not undo successful requests. Refresh and review failed requests before
   selecting them again. This is bulk approval, not unattended auto approval.
4. As director, select future requests and click **Review selected later**.
   Add an optional note such as “Discuss March annual leave closer to the date.”
   You can also open one request and click **Move to Review later**.
5. Those requests remain pending in **Review later**, outside **Action needed**,
   **Active and history**, and bulk approval. Their current approval stage,
   dates and balances are preserved; approval is blocked until restored.
   Directors can defer any pending stage, which also pauses earlier reviewers.
6. When ready, open **Review later**, select requests and click **Restore
   selected**, or open one and click **Restore to main queue**. Requests return
   to their existing stages. They are neither approved nor restored on a timer.

Moving and restoring requests increments their versions and records immutable
history. Editing the dates of a deferred request keeps it in Review later,
even when the date edit starts a new approval cycle. Approval status and
category definitions are unchanged. Migration
`202611170027_request_review_later.sql` adds two tables for queue placement and
history; it was applied only to the new test project. No existing requests are
moved by this migration. `ENABLE_REQUEST_QUEUE_TOOLS` additionally checks the
test project connection and port-3001 app address. Production does not use the
new tables when this pilot is disabled.

Approval email continues to go to the isolated Mailpit inbox on **8026**, with
recipient addresses rewritten. The local Gmail workflow remains unpublished.

To verify the deployed feature using a synthetic request:

```powershell
node scripts/smoke-request-queue-test.mjs
```

The script guards the test target, checks authorization, filtering, deferral,
restoration, stale versions and the full approval sequence, then cancels its
synthetic request and disables its synthetic accounts. Their audit history is
retained. It verifies existing requests, users, roster and balances are
unchanged and saves `.local-development/supabase-test/request-queue-report.json`.

Stop only this test stack with:

```powershell
docker compose -f compose.supabase-test.yaml down
```

Do not use **Start Docker.cmd**, `npm run dev`, or the existing production
migration/account commands for this test setup: some load `.env.local`. Use the
explicit helpers and standalone Compose file above. No production restart,
project relinking, migration-history repair or source database write is needed.

## Commencement-based annual leave (test pilot)

Migration `202611220028_service_year_leave.sql` adds employment profiles,
confirmed contracts, dated leave periods, an immutable transaction ledger and
HR reminder jobs. The runtime guard requires the configured test project, a different protected
source project, app URL `http://127.0.0.1:3001` and
`ENABLE_SERVICE_LEAVE=true`. The production project is excluded.

1. Open **Annual leave → Employment & leave years** as HR or Director.
   The employee details editor also links directly to this screen.
2. Choose an employee and enter their verified original commencement date.
   Choose existing (probation completed/exempt) or new (probation applies).
3. Set the current contract's start anniversary and one- or two-year length.
   Two-year contracts allow year-one usage to borrow from year two after
   probation. A separately renewed contract is not a borrowing source.
4. For a new employee, confirm the first day after probation, its total leave
   allowance, and probation days already used/approved, including off-system
   usage. The suggested end is commencement plus 180 calendar days; HR must
   account for excluded days. Probation leave is part of annual entitlement.
5. Enter the reconciled remaining balance for each contract year, **after all
   approved commitments**. Existing adjustments and off-system usage must be
   included. These fields intentionally have no guessed default.
6. Enter an audit note and click **Preview opening balances**. Review the
   imported approved leave and each opening adjustment. Confirm the checkbox,
   then activate. A changed approval/balance invalidates an old preview.
7. After a leave year ends, use **Approve unused days for carryover**. HR chooses
   the amount; the transfer is atomic and checked against the latest balance.
   A confirmed next contract is required. Unapproved days remain visible in
   their original period and cannot be spent in the next year automatically.
8. Use **Record confirmed contract renewal** for the next one or two years.
   Renewal preserves commencement and previous balances. Probation changes and
   balance corrections each require an audit note and current account version.

Employees awaiting setup continue using the previous calendar-year engine.
Activating an employee freezes that employee's legacy ledger as history; it is
never added to the new balance. Approved requests with accounting snapshots
are mapped into the new periods, so cancellation reverses their exact funding.
Uncovered future approved leave or missing snapshots block activation for HR
reconciliation. Original commencement is locked after activation: correcting it
requires a reviewed data migration, not a silent reset of earned leave.

The existing workday rules remain: Friday is excluded for ordinary employees;
doctors use their snapshotted schedules. Pending requests do not reserve days.
Final approvals, date corrections, carryover, adjustments and cutover share an
employee lock to prevent overspending. The same checks apply to bulk approval.
Dates spanning an anniversary are allocated separately. February 29 anniversaries
use February 28 in non-leap years, derived from the original commencement.

The periodic notification claim checks for employees with a positive unused
balance within 60 days of their next commencement anniversary. It queues one
job per period/active HR recipient, catches up after downtime before the
anniversary, and validates eligibility before delivery. Emails show remaining,
approved future, and pending days separately. Existing delivery retries remain
at-least-once. In this stack all recipients are rewritten to Mailpit's test
domain; no production inbox receives messages.

Validation: `node --env-file=.env.development scripts/test-intake.mjs` includes
the new isolated `service_leave_smoke` database. Unit tests cover the date rules
and production exclusion. Never point these disposable tests at Supabase.

To check the deployed test app, run `node scripts/smoke-service-leave-test.mjs`.
It creates synthetic employees and an HR account, verifies opening-balance
preview, activation, carryover, renewal, stale decisions and reminder delivery
to Mailpit, then archives the employees and disables its HR account. Their
audit history remains available. The before/after comparison excludes the
synthetic employees and the balance accounts automatically created for them;
existing employee records, requests and balance ledgers must stay unchanged.
Results are saved in
`.local-development/supabase-test/service-leave-report.json`. This check uses
authenticated HTTP requests; it does not verify browser interactions.

For eventual production rollout, inspect the live deployed schema and migration
history again, make a restorable backup, reconcile HR data and use a reviewed
release. Do not enable the pilot by weakening its guard or push every pending
development migration. Do not restore this test database over production.
