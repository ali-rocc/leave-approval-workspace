# V2 submission intake and local verification

> Advanced maintenance workflow. For a fresh checkout, start with the isolated
> [demo in the README](../README.md#try-it-locally). These procedures require
> separately configured service accounts and, where stated, your own private exports.
> Private exports and generated credentials are intentionally not included.

For the current development setup built on the supplied **Google Sheets Trigger +
IF routing** and **Gmail** workflows, follow the [step-by-step development guide](n8n-development-step-by-step.md).
The default development installer now prepares those copies and disables Mailpit
delivery. The scheduled physical-row reader below remains a separate option; its
checkpoint/first-row instructions do not apply to the trigger-based copy.

Every new form response is saved before business validation. Invalid responses appear in **Submission issues** and remain outside the approval calendar until corrected. HR and Medical Directors can see all submissions and correct, retry or dismiss with an audit note. Supervisors and viewers cannot access submission issues; supervisors review valid requests through the approval workflow. Applicants receive an explanation by email; they do not need an app account.

## Data flow

```text
Google Form → append-only response sheet → scheduled n8n V2 intake
  → signed checkpoint lookup → read physical rows → signed durable receipt
  → validate and resolve employee → existing Supervisor → HR → Director approvals
                               ↘ Submission issues + staff/applicant emails
Scheduled recovery → saved received/retry_pending submissions → retry processing
```

`intake_sources` records the spreadsheet ID, numeric worksheet gid, header row and first new row at cutover. `next_row` advances only across contiguous saved receipts. `(source_id, row_number)` is unique. Replayed identical rows return the same receipt; changed rows return `SOURCE_ROW_CHANGED`. Leave and excuse submissions can share one unified source or use separate sources.

`intake_submissions` keeps original/current permitted fields, normalized issues, state, supervisor, employee, attempts, version and the resulting request ID. `intake_submission_events` records immutable original receipt and correction history. National/Iqama ID and unrelated columns are excluded before sending and again at the API boundary. n8n templates disable execution payload retention; manual previews can still expose source columns, so use synthetic sheets for testing.

The states are `received`, `retry_pending`, `needs_attention`, `processed`, and `dismissed`. Technical errors roll back request creation and retry after 1, 2, 4, 8, 16, 30 and 30 minutes, stopping after eight attempts. The issue is visible while waiting; staff email is queued when retries are exhausted. Correct/retry actions use an optimistic version and row lock. Corrected submissions enter the existing approval workflow; no balance is deducted by intake.

Issue emails use the existing durable notification outbox, with separate intake claims and leases. Corrections invalidate unsent stale messages. As with existing mail delivery, a successful send followed by a lost acknowledgement can cause a duplicate email. A login is required for staff links. Applicant messages contain field errors, not approval actions. Invalid/disputed email uses an unambiguously identified roster address; contradictory identities suppress applicant email. HR may confirm a valid alternate address for this submission without changing the roster.

## Local development on this computer

The Windows launchers start the isolated demo on port 3100. To prepare the
separate n8n development stack described here, use Node 24 and run:

```sh
npm ci
node scripts/prepare-development.mjs
docker compose --env-file .env.development -f compose.yaml -f compose.development.yaml up -d --build --wait
node --env-file=.env.development scripts/seed-development.mjs
```

This generates new private development secrets if the file is absent, and uses a
separate development database volume. Complete n8n's owner-account setup at first
visit. Retain the same environment file and encryption key for subsequent starts.
This stack permits external integrations; use controlled test accounts only.

- App: <http://localhost:3000/submissions>
- n8n: <http://localhost:5679>
- Captured email: <http://localhost:8025>
- Local staff credentials: `.local-development/login.txt` (git-ignored)

The development overlay sets n8n's public editor and webhook URLs to port 5679.
Its Google OAuth callback is `http://localhost:5679/rest/oauth2-credential/callback`;
add that exact URI to the Google OAuth client's **Authorized redirect URIs**.
The callback displayed in n8n is generated from the server configuration and is not
an editable credential field. Docker still uses port 5678 inside its network.
After changing these URL settings, recreate the container and refresh the editor:

```powershell
docker compose --env-file .env.development -f compose.yaml -f compose.development.yaml up -d --no-deps --force-recreate n8n
```

Recreation retains the existing n8n data volume and encryption key, including the owner
account, workflows and saved credentials.

Accounts are `director@local.test`, `hr@local.test`, `supervisor@local.test` and `viewer@local.test`. They share the generated development password. The sample employee is **Local Sample Applicant**, Nursing, `applicant@local.test`. Test accounts and emails exist only locally.

Run one app server on port 3000. An additional `next start` instance can conflict with Docker and make `localhost` open a different database-backed app. The production-layout smoke check encountered this conflict; stopping the duplicate project server restored the Docker app at the addresses above.

To reproduce the optional automated **Mailpit capture** setup after starting the stack:

```powershell
npm run n8n:build
node --env-file=.env.development scripts/install-development-n8n.mjs --mailpit
node --env-file=.env.development scripts/smoke-intake-development.mjs
node --env-file=.env.development scripts/test-intake.mjs
```

With `--mailpit`, the installer replaces its four test template IDs and three local credential IDs, then restarts local n8n. It disables the development Gmail and unified-trigger copies and activates recovery, synthetic receipt tests and **Mailpit** email capture. Google Sheets intake remains inactive. Re-running this option resets edits made to those test templates. The smoke test leaves an unresolved synthetic issue for review and writes `.local-development/smoke-report.json`. Omit `--mailpit` for the default Gmail setup described in the new guide.

The Postgres suites use disposable local `intake_smoke` and `leave_smoke` databases, with guards against remote URLs. `npm test` alone skips those suites; use the command above to execute them. The existing approval lifecycle, including Supervisor → HR → Director and notifications, is covered alongside receipt/correction/retry cases.

To test actual Sheets reads, connect a **Google Sheets OAuth2 API** credential in n8n, create a synthetic response sheet, register it against the local database and set the source ID in **Configuration**. The production trigger used **Google Sheets Trigger OAuth2 API**, a different credential type. Workflow exports contain references, not OAuth tokens; a new n8n account needs its own credential connection:

```powershell
node --env-file=.env.development scripts/intake-source.mjs --local test-sheet "Test response sheet" SPREADSHEET_ID WORKSHEET_GID unified 2
```

Replace the spreadsheet ID and worksheet gid. Row 2 is appropriate for a fresh synthetic sheet whose headers occupy row 1. Select the signing credential on both Crypto nodes. Ensure headers are unique, dates display as `M/D/YYYY`, and timestamps use Riyadh time. Read rows with the built-in Sheets node's `row_number`; never calculate identity from an item index. A blank physical row stops the contiguous checkpoint from advancing, so keep response sheets append-only without inserted gaps.

Keep original sheets unchanged after receipt: do not sort, delete, insert or edit rows. Use the application correction screen. A changed sheet or replacement form requires a new source identity. Authentication/network failures before receipt are retried by the next scheduled poll; they cannot appear as saved submissions until the app can receive them. This feature does not monitor n8n uptime or Google OAuth expiry.

## Signed integration endpoints

All use POST and the existing signature headers: `X-Leave-Timestamp` (ISO timestamp within five minutes) and `X-Leave-Signature: sha256=<hex HMAC>`, calculated over `timestamp + '.' + exact JSON body` with `N8N_INGESTION_SECRET`. Bodies are limited to 128 KB.

| Endpoint suffix under `/api/v1/integrations/n8n/intake/` | Body                                                                                     | Result                                                                         |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `checkpoint`                                             | `{ "sourceId": "main-form" }`                                                            | Source configuration and next physical row                                     |
| `submissions`                                            | `{ "sourceId": "main-form", "rowNumber": 123, "fields": { "Employee Email": "wrong" } }` | Durable receipt: HTTP 201 new / 200 replay, with state and optional request ID |
| `process`                                                | `{ "limit": 25 }`                                                                        | Process due saved submissions independently of new rows                        |

Invalid form answers are successful receipts with `needs_attention`; malformed envelopes, unknown sources and authentication errors are transport failures. The source checkpoint advances after receipt commits, even if immediate processing fails. A separate recovery schedule must stay active.

## Compatibility with the supplied production exports

The supplied unified workflow routes on **Type of Request**, then validates inside n8n before calling `/api/v1/leave-requests` or `/api/v1/excuse-requests`. A thrown validation error prevents that row from reaching the app. V2 replaces those branches with durable receipt first, then app validation; both leave and excuse still use the existing approval process.

The form's bilingual headers are supported, including **Start Excuse Time**, **End Excuse Time**, separate leave/excuse date and reason columns, and the long **Direct Supervisor** header. `Yes نعم` and `No لا` are accepted. Administrator and Call Center map to Reception. Multiple uploaded Drive links retain the legacy first-valid-link behavior; the original permitted cell remains in submission history. The checked-in `n8n-local/fixtures/unified-production-layout.sample.json` uses these headers with entirely synthetic answers.

The supplied email workflow already claims and sends arbitrary rendered outbox messages. Its V2 replacement adds the repository's 30-minute safety sweep to recover jobs when a webhook is missed. All prepared workflows disable execution payload retention and omit the export's pinned applicant record.

Generate a private server bundle after regenerating the generic templates:

```powershell
node scripts/build-intake-workflows.mjs
node scripts/prepare-production-intake.mjs "PATH_TO_PRODUCTION_INTAKE.json" "PATH_TO_PRODUCTION_EMAIL.json"
```

This only writes `.local-development/production-v2/`: three inactive workflows, `source-config.json` and a cutover README. It preserves the exported app origin, sheet identifiers and compatible credential references without executing exported Code nodes or copying pinned data. The first new row is deliberately unset. The Sheets reader credential must be selected separately. New workflow IDs avoid overwriting the existing production flows on import. The email replacement uses the existing webhook path, so disable the old email workflow before activating the replacement.

The supplied endpoints use `http://host.docker.internal:3000`. They establish how n8n reaches the app, but do not identify the database host, server environment file, public app address or backup procedure. Verify those on the application server before rollout.

## Moving V2 to the application server later

Local testing has not updated the application server or Supabase. Keep the server's database URL, CA certificate, public app URL, n8n encryption key and live credentials. **Do not transfer `.env.development`, the whole `.local-development` folder, local Postgres volumes or Mailpit workflows to production.** Only the reviewed `production-v2` bundle is intended for later server import. The Windows development launchers are for this workstation; keep the server's existing deployment command and environment file.

1. Back up Supabase and export current server workflows; record the app image/version, n8n volume and encryption key securely. Verify all existing migrations through `202608090023_leave_category_catalog.sql` have been applied.
2. Import the prepared bundle's `durable-google-sheets.json` and `recover-submissions.json` inactive, or configure the generic `n8n-local/v2` templates manually. Verify the server app origin in each Configuration node, select a **Google Sheets OAuth2 API** credential, and select the Crypto credential using the server's ingestion secret. Duplicate the intake workflow with a new workflow ID for each response sheet. Recovery is shared.
3. Apply `supabase/migrations/202611140024_submission_intake.sql` to Supabase **once in a transaction**, using the established server migration process. Do not use `docker/migrate.sh` for hosted Supabase: that script targets the Compose-local database. Build/deploy the V2 app with the server's existing environment. The additive migration prevents the old app from claiming intake email types.
4. Briefly pause form acceptance for the cutover. Let existing workflows finish successfully delivered pre-cutover rows, then disable the old intake workflows. Record the first **new physical row** for each response sheet. Historical failed executions are outside this cutover; do not reset the starting row to 2 on a sheet containing old requests.
5. Register sources using a server environment file containing the existing database URL and CA certificate:

   ```powershell
   node --env-file=.env.server scripts/intake-source.mjs main-form "Unified request form" SPREADSHEET_ID 0 unified FIRST_NEW_ROW
   ```

   Replace all uppercase placeholders; `0` is only correct if it is that worksheet's numeric gid. The command inserts a new source and refuses to overwrite an existing source/checkpoint. It needs Node 24 and the repository dependencies. Set that source ID in the corresponding workflow Configuration node.

6. Activate V2 intake and recovery. Replace the old Gmail outbox worker with the prepared `email-outbox.json` after verifying its credentials and disabling the old worker, or add the same safety schedule to the existing worker. Keep the app's notification webhook URL consistent. Resume form acceptance. Do not run old and V2 intake on the same new rows: their external request IDs differ. Verify one valid and one deliberately invalid synthetic submission, staff access and delivery, then correct the invalid one through HR. The email worker renders the new message types through the app's claim endpoint without a Gmail node change.
7. Confirm new requests still progress Supervisor → HR → Director, inspect `Submission issues` and outbox delivery, and record the source checkpoint for handover.

For application rollback, stop the V2 intake/recovery workflows and use the previous app image. Retain the additive schema and saved receipts. Do not delete submissions or restart old intake from rows already accepted by V2; reconcile the cutover boundary first to prevent duplicate approvals. Resume V2 against the same sources/checkpoints after the fix. A database restore requires the normal restore/reconciliation procedure, because it can discard receipts or notifications created after the backup.

## Validation status

The local smoke test exercises real n8n 2.31.5 HMAC signing with synthetic responses using the production leave/excuse headers, mixed valid/invalid submissions, replay, authenticated staff access, same-origin checks, captured SMTP email acknowledgement, correction and stale-version rejection. Automated Postgres tests cover transaction rollback, concurrent workers, scope restrictions, email mismatch/ambiguity and immutable history. The production-bundle tests verify inactive imports, credential-type handling, safety-sweep wiring and exclusion of pinned data/exported code. A live Google Sheets OAuth pull and a visual browser check still require verification; no browser backend was available in this session.
