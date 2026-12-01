# Supabase and Vercel setup

The committed Supabase migration creates a fresh test database with synthetic
people and a generic workspace name. It does not copy the existing SQLite data
or commit an application account/password.

## Create and configure the project

1. Create a new Supabase project for testing.
2. In **Connect**, select the **Transaction pooler** connection string. Use port
   `6543`, replace the password placeholder, and URL-encode special characters
   in that password.
3. Add the complete URI as the server-only `SUPABASE_DATABASE_URL` value in
   `.env.local` and in the Vercel project. Never prefix it with `NEXT_PUBLIC_`.
4. Download the Supabase CA PEM, base64-encode it, and store it as the
   server-only `SUPABASE_CA_CERT_BASE64`. Enable Supabase SSL enforcement.
5. Link the Supabase CLI project and use reviewed `supabase db push` releases.
   Do not routinely apply production changes through the SQL Editor because
   it does not maintain CLI migration history.
6. Add `N8N_INGESTION_SECRET`, a different `N8N_NOTIFICATION_SECRET`, the
   hosted `N8N_NOTIFICATION_WEBHOOK_URL`, `APP_BASE_URL`, and `APP_TIME_ZONE`
   to `.env.local` and the matching Vercel environments. n8n sends signed
   requests to the app's HTTPS endpoints; it must not receive the database URI.
7. Deploy the app and set `APP_BASE_URL` to its final HTTPS origin. Do not add a
   `NEXT_PUBLIC_` version of any database or integration secret.

The migrations currently required are:

1. `202607250001_initial_schema.sql`
2. `202607250002_email_notifications.sql`
3. `202607250003_excuse_requests.sql`
4. `202607260004_annual_leave_balances.sql`
5. `202607260005_leave_request_date_changes.sql`
6. `202607260006_initial_submission_director_notifications.sql`
7. `202607260007_employee_submission_receipts.sql`
8. `202607260008_employee_email_updates.sql`
9. `202607270009_account_email_changes.sql`
10. `202607270010_account_email_change_notifications.sql`
11. `202607270011_preserve_account_notification_delivery.sql`
12. `202607270012_account_email_confirmation_rate_limits.sql`
13. `202607270013_department_manager_assignments.sql`
14. `202607270014_revoke_browser_function_execution.sql`
15. `202607280015_administration_department.sql` (transitional roster release)
16. `202607280016_employee_department_memberships.sql`
17. `202607290017_workspace_branding.sql`
18. `202607300018_employee_decision_notifications.sql`
19. `202608020019_employee_birthday_notifications.sql`
20. `202608030020_monthly_excuse_balances.sql`
21. `202608030021_three_stage_approval_workflow.sql`

Apply all twenty-one before starting the deployed app or activating hosted n8n workflows. Migration
016 adds Accounting and Inventory, backfills every employee's primary membership, and removes the
transitional Administration department when it is empty. Migration 018 queues non-actionable
applicant updates for final approval, rejection, and cancellation. Migration 019 adds optional
employee birthdates and idempotent annual birthday greetings. Migration 020 adds the non-carrying
240-minute monthly excuse allowance, immutable approval debits and reversals, and audited balance
adjustments. Migration 021 adds the fixed Direct Supervisor, HR Manager, and Medical Director
workflow, including durable coverage and balance-verification audit fields. If
migrations 001-013 were entered manually in the SQL Editor, do not replay them. The live schema has
already been catalog-audited; follow the migration-history repair and guarded 014-021 rollout in
[the Vercel deployment runbook](vercel-deployment.md). The
`database/migrations` directory is a legacy SQLite test fixture, not a
production migration source.

The Next.js server connection is exposed by
`src/lib/database/postgres.ts`. It uses `postgres.js` with prepared statements
disabled, as required by transaction-pooler mode, a small bounded pool per warm
server instance, and verified TLS when the CA is configured. `postgres.js`
owns socket liveness and reconnection; the application deliberately avoids a
separate preflight probe that could destroy unrelated in-flight work. Use
`sql.begin(async (transaction) => ...)` for atomic approval updates.

## Seed behavior

- The workweek begins on Saturday and all sample schedules exclude Friday.
- The workflow is Direct Supervisor coverage review, HR balance/eligibility review, then Medical
  Director final approval (stored under the backwards-compatible `supervisor_then_director` value).
- Eight obviously synthetic doctors and synthetic employees are included.
- Reserved `example.test` email addresses cannot deliver real mail.
- No user account is seeded. After the migrations are applied, bootstrap a
  director with a generated password:

  ```powershell
  npm run user:bootstrap -- director.alpha@example.test "Sample Director Alpha"
  ```

  The command reads `SUPABASE_DATABASE_URL` from `.env.local`, prints the
  temporary password once, and forces a password change at first sign-in.

All tables have row-level security enabled with no browser-facing policies. The
application must access them only through authenticated server routes. The
transaction-pooler database URI grants powerful server access and must never be
included in client JavaScript, email links, n8n workflow exports, or logs.

An employee has one primary department and can have additional department memberships. Staffing
counts, supervisor routing, employee lookup, and directory filters use those memberships. Annual leave
still has one account per employee and is displayed under the primary department, so a
cross-functional employee is never given two balances.

## First end-to-end test

1. Sign in as the bootstrapped director and change the temporary password.
2. Create Direct Supervisor and HR Manager accounts with inboxes you control in **Settings > Users**.
3. In **Settings > Workflow & routing**, assign the supervisor to the placeholder employee's department.
4. Reload Settings to confirm that assignment was saved.
5. Optionally put that supervisor's exact email address in the Google Form supervisor option. A valid
   form selection takes precedence; otherwise the department assignment is used. The resolved
   supervisor is snapshotted, so later Settings changes do not rewrite this request.
6. Replace `https://leave-workspace.example.com` in the n8n workflow exports
   with the deployed origin, attach the credentials, and publish them.
7. Submit one synthetic request. Confirm supervisor coverage first, HR balance review second, then
   the Medical Director's final decision.
8. Import the regenerated `approval-email-outbox.json`, attach the same Header
   Auth and Gmail credentials, confirm both execution-data retention settings
   are **none**, and publish it. From **Account**, request a change between two
   controlled inboxes. Verify the new inbox receives the fragment-based
   confirmation link and the former inbox receives a token-free alert only
   after confirmation.

Changing a department assignment does not require changing the n8n email workflow. Supabase writes
the resolved recipient into each outbox job, and n8n sends every claimed job to that address.

Sample `example.test` addresses are deliberately non-deliverable. Use controlled
test inboxes for email delivery without adding real employee names to source.
