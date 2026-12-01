# Vercel production deployment runbook

This runbook moves the private leave and excuse workspace from LAN development to Vercel without
moving secrets into the browser or relying on local files. It assumes Supabase is the authoritative
database and n8n remains the Google Forms, Google Sheets, Gmail, and notification worker.

Do not put real employee leave reasons, medical documents, or identity data through the production
system until every launch gate below is complete. The repository's people and schedules are
synthetic placeholders.

## Architecture after deployment

```text
Google Form -> Google Sheet -> hosted n8n -> signed HTTPS intake -> Vercel Next.js
                                                            |-> Supabase Postgres
Browser -> canonical HTTPS Vercel origin -> authenticated APIs -> Supabase Postgres
Vercel -> authenticated hosted-n8n webhook -> outbox claim -> Gmail -> secure review link
                                  30-minute rescue sweep ---^
```

Vercel Functions run in Singapore (`sin1`) near the current Supabase Singapore pooler. Fluid
Compute is enabled in `vercel.json`. The application uses Node.js 24 and Supabase's transaction
pooler on port 6543.

## Launch gates

The first production deployment is not ready for real employee data until all of these are true:

- The project is in a private GitHub repository and CI passes on `main`.
- Supabase migration history is reconciled through migration 021.
- A tested backup exists outside the production project.
- Supabase SSL enforcement is enabled and `SUPABASE_CA_CERT_BASE64` is configured.
- Production and Preview do not share a database or notification credentials.
- n8n runs at a public, always-on HTTPS origin. The checked-in local Docker Compose file is not
  exposed to the internet.
- All four n8n-to-application URLs use the canonical Vercel origin.
- The Vercel-to-n8n production webhook URL is active and public.
- Active Direct Supervisor, HR Manager, and Medical Director accounts use controlled, deliverable inboxes. Reserved
  `example.test` accounts cannot receive mail.
- Vercel Firewall rate limiting protects `POST /api/v1/auth/login`.
- One synthetic leave and one synthetic excuse complete the entire email and approval lifecycle.
- The clinic has approved its privacy, retention, access, incident-response, and cross-border data
  handling arrangements.

Run the repository gate after the production values are in `.env.local`:

```powershell
npm run deploy:check
```

The command is read-only. It does not print secrets or mutate Supabase. A failure means deployment
preparation is incomplete, not that the existing local app is broken.

## 1. Privacy and data-location decision

Leave reasons and supporting documents can contain identifiable health or employment information.
The current Supabase project is in Singapore, and Vercel Functions are configured for Singapore,
so real Saudi employee data may involve a transfer outside the Kingdom.

Before real use, obtain the clinic's legal/privacy sign-off for the Saudi Personal Data Protection
Law, the applicable transfer mechanism, vendor processing terms, access roles, retention periods,
breach response, and deletion/export requests. This runbook is an engineering control checklist,
not legal advice. See the official [Saudi PDPL guide](https://dgp.sdaia.gov.sa/wps/wcm/connect/85a664fd-6e4e-4edb-bab4-1cbdb02ba6d5/Guide%2Bto%2Bthe%2Bsaudi%2BPDP%2Blaw%2BHANDBOOK__%D9%90EN.pdf)
and [cross-border transfer regulation](https://dgp.sdaia.gov.sa/wps/portal/pdp/knowledgecenter/details/RegulationonPersonalDataTransferOutsidetheKingdom/).

Minimize collection before launch. In particular, do not send National/Iqama numbers to the app
or retain them in n8n execution data. The supplied normalizer already drops that field, and the
intake workflows now retain neither successful nor failed execution payloads.

## 2. Put the repository in private GitHub

This workspace currently has an empty `.git` directory rather than a usable Git repository. Create
an empty **private** GitHub repository first. Then, from the project folder, initialize and connect
it only after confirming the repository URL:

```powershell
git init
git branch -M main
git remote add origin https://github.com/YOUR-ACCOUNT/YOUR-PRIVATE-REPOSITORY.git
git check-ignore .env.local
git status --short
```

`git check-ignore .env.local` must print `.env.local`. Also verify `.vercel`, `data` logs, n8n
credentials, downloaded certificates, database dumps, and local environment files are not staged.
Review the first commit before pushing. Do not paste a database password or n8n secret into a
command that will be saved in shell history.

The included GitHub Actions workflow uses Node 24 and gates pull requests and `main` on exact
dependency installation, formatting, type checking, linting, tests, and a production build. It uses
only reserved/loopback placeholder configuration and cannot contact Supabase or n8n. Dependabot
opens bounded weekly npm and monthly Actions update pull requests.

## 3. Back up and reconcile Supabase migrations

### Current state

A read-only catalog audit found all 29 expected tables, 26 expected function names, 47 final
triggers, and the migration-013 department-routing behavior in the live project. All public tables
have RLS enabled and there are no browser policies. The schema therefore contains the effects of
migrations 001 through 013.

Those files were applied manually in the SQL Editor, so `supabase_migrations.schema_migrations` is
missing. A dashboard count such as six migrations does not mean the other schema effects are
absent. Do **not** rerun migrations 007-013 blindly.

### Backup first

Before repairing history or applying any pending migrations through 021:

1. Pause both intake workflows and the notification workflow in n8n.
2. Create an off-site logical backup using the supported Supabase CLI/`pg_dump` workflow or confirm
   a retained platform backup for the current project plan.
3. Restore that backup into a separate test project and record that the app can read it.
4. Record an acceptable recovery-point objective and recovery-time objective.

See [Supabase backups](https://supabase.com/docs/guides/platform/backups). Free projects need a
regular off-site logical-export process; paid plans provide retained platform backups, with PITR on
eligible plans.

### Repair history without replaying SQL

Install the official Supabase CLI, initialize/link this repository, and verify the project reference.
Then mark only the already-audited versions as applied:

```powershell
npx supabase login
npx supabase init
npx supabase link --project-ref YOUR_PROJECT_REF
npx supabase migration repair 202607250001 --status applied
npx supabase migration repair 202607250002 --status applied
npx supabase migration repair 202607250003 --status applied
npx supabase migration repair 202607260004 --status applied
npx supabase migration repair 202607260005 --status applied
npx supabase migration repair 202607260006 --status applied
npx supabase migration repair 202607260007 --status applied
npx supabase migration repair 202607260008 --status applied
npx supabase migration repair 202607270009 --status applied
npx supabase migration repair 202607270010 --status applied
npx supabase migration repair 202607270011 --status applied
npx supabase migration repair 202607270012 --status applied
npx supabase migration repair 202607270013 --status applied
npx supabase migration list
npx supabase db push --dry-run
```

The dry run should show any migrations through 021 that are not already recorded. Review them, then apply them through the same protected
release path. Migration 016 is intentionally safe to re-run after the guarded roster reconciliation,
so projects where its schema was installed by that command can still let the CLI record the ordered
migration normally:

```powershell
npx supabase db push
npx supabase migration list
```

Migration 014 revokes function execution from `PUBLIC`, `anon`, and `authenticated`. Migration 016
adds cross-department employee memberships and removes the transitional Administration department
when it is empty. Migration 017 applies the default workspace name, migration 018 adds transactional
employee decision messages, and migration 019 adds employee birthdates and annual birthday
greetings. Migration 020 adds monthly excuse allowance accounts, immutable approval-cycle ledger
entries, and audited adjustments. Migration 021 installs the mandatory Direct Supervisor -> HR
Manager -> Medical Director sequence and its immutable coverage/balance confirmations.
The browser does not call Supabase directly, so application traffic continues through the server
connection.
Use migration files and reviewed CLI pushes for all future schema changes; dashboard SQL changes do
not create reliable migration history. See the official
[Supabase migration workflow](https://supabase.com/docs/guides/deployment/database-migrations).

## 4. Harden the Supabase connection

1. In Supabase Database Settings, download the project's CA certificate.
2. Encode the PEM file as one base64 value. In PowerShell:

   ```powershell
   [Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\path\to\supabase-ca.crt"))
   ```

3. Store that output as `SUPABASE_CA_CERT_BASE64` in local deployment testing and Vercel. The CA is
   not a password, but keep configuration files out of Git.
4. Enable **Enforce SSL** in Supabase Database Settings.
5. Keep `SUPABASE_DATABASE_URL` on the transaction pooler, port 6543, with prepared statements
   disabled. Do not use a `NEXT_PUBLIC_` database variable.
6. Run Supabase Security Advisor and Performance Advisor. Resolve exposed objects, missing indexes,
   or invalid recommendations before real traffic.
7. Enable MFA for Supabase administrators and restrict project membership.

The runtime verifies the pooler certificate and hostname when the CA is supplied. `postgres.js`
owns socket liveness and opens replacement connections when a frozen Vercel instance resumes; the
application does not run a shorter preflight probe or destroy the shared pool around in-flight
work. It never retries an application transaction whose commit outcome is unknown. This follows
Supabase's
[serverless connection guidance](https://supabase.com/docs/guides/troubleshooting/troubleshooting-connect_timeout-or-hanging-queries-in-vercel-serverless-functions-775f92)
and [SSL guidance](https://supabase.com/docs/guides/platform/ssl-enforcement).

The current pooler username uses the high-privilege `postgres` role. It is acceptable only for the
synthetic staging rollout. Before real employee data, create and test a least-privileged runtime
login with only the table, sequence, and function rights the server needs; reserve the owner/direct
connection for migrations and backups.

## 5. Move n8n to an always-on HTTPS host

Vercel cannot reach `localhost`, `127.0.0.1`, `host.docker.internal`, or the clinic LAN. Use n8n
Cloud or a production-hardened always-on n8n host with a public HTTPS domain. Do not expose
`n8n-local/compose.yml`: it binds to loopback and disables secure cookies for local development.

On the hosted n8n instance:

1. Back up the n8n encryption key and use secure cookies, HTTPS, access controls, updates, and
   encrypted credential storage.
2. Recreate the Google Sheets, Gmail, Crypto HMAC, and HTTP Header Auth credentials. Hosted OAuth
   callback URLs differ from the local instance, so reauthorize Google Sheets and Gmail.
3. Import the three generated workflow JSON files.
4. Replace the application origin in exactly four workflow URL fields:
   - **POST Leave Request** -> `/api/v1/leave-requests`
   - **POST Excuse Request** -> `/api/v1/excuse-requests`
   - **Claim Email Jobs** -> `/api/v1/integrations/n8n/notifications/claim`
   - **Acknowledge Delivery** -> `/api/v1/integrations/n8n/notifications/{id}/ack`
5. Configure the Crypto HMAC credential with `N8N_INGESTION_SECRET`.
6. Configure the three notification nodes with an Authorization Header Auth credential whose value
   is `Bearer <N8N_NOTIFICATION_SECRET>`.
7. Select the hosted Gmail sender and controlled Google Sheets.
8. Activate the notification workflow and copy its production URL:
   `https://YOUR-N8N-HOST/webhook/leave-approval-notifications`.
9. Keep both success and error execution-data retention set to `none` on all three workflows.
10. Run n8n's built-in [security audit](https://docs.n8n.io/hosting/securing/security-audit/) and
    configure failure alerts that do not copy private payloads.

Normal email delivery is webhook-driven immediately after a committed database change. A single
30-minute Schedule Trigger is also included as a low-resource recovery sweep for durable outbox jobs
stranded by a network interruption. It is not every-minute polling. Delivery remains at-least-once:
Gmail success followed by repeated acknowledgement failure can rarely produce a duplicate.

If Vercel Deployment Protection also covers the production origin, add its automation-bypass header
to all four n8n-to-Vercel HTTP nodes. The application HMAC/bearer authentication is still required.
See [automation bypass](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection).

## 6. Create and configure the Vercel project

1. Import the private GitHub repository into Vercel.
2. Keep the framework preset as Next.js and Node.js as 24.x.
3. Keep Fluid Compute enabled and the Functions region as Singapore (`sin1`), already declared in
   `vercel.json`. Static assets remain globally served.
4. Choose one stable canonical production origin. A Vercel production domain can be used for the
   synthetic rollout; a custom HTTPS domain is preferable before real use.
5. Add these **server-only** Production variables:

   | Variable                       | Production value                                       |
   | ------------------------------ | ------------------------------------------------------ |
   | `SUPABASE_DATABASE_URL`        | Populated Supabase transaction-pooler URI on port 6543 |
   | `SUPABASE_CA_CERT_BASE64`      | Base64-encoded Supabase CA PEM                         |
   | `N8N_INGESTION_SECRET`         | Random 32+ character HMAC secret                       |
   | `N8N_NOTIFICATION_SECRET`      | Different random 32+ character bearer/token secret     |
   | `N8N_NOTIFICATION_WEBHOOK_URL` | Active hosted n8n production `/webhook/` HTTPS URL     |
   | `APP_BASE_URL`                 | Exact canonical public HTTPS origin, with no path      |
   | `APP_TIME_ZONE`                | `Asia/Riyadh`                                          |

6. Never create `NEXT_PUBLIC_` versions of these values. Environment changes apply only to new
   deployments, so redeploy after any correction.
7. Do not give Preview deployments the Production database or notification secrets. Either use a
   separate staging Supabase/n8n setup or leave Preview runtime deployments intentionally blocked.
8. Enable Standard Deployment Protection for previews. Protecting Production requires the n8n
   bypass described above.
9. Configure a Vercel Firewall rate-limit rule for `POST /api/v1/auth/login`. The application also
   throttles by hashed email, but edge IP limiting prevents fake-address CPU and storage spraying.
10. Restrict Vercel team membership and require MFA.

Vercel's build runs a non-secret environment gate before `next build`. It rejects missing secrets,
local/test origins, a non-pooler database URI, missing CA, reused integration secrets, and a test n8n
webhook. See [Vercel environment variables](https://vercel.com/docs/environment-variables),
[Node.js runtime](https://vercel.com/docs/functions/runtimes/node-js), and
[Function regions](https://vercel.com/docs/functions/configuring-functions/region).

## 7. Deploy and run smoke tests

Before deploying, run locally:

```powershell
npm ci --engine-strict=false
npm run format:check
npm run typecheck
npm run lint
npm test
npm run build
npm audit --audit-level=moderate
npm run deploy:check
```

Use Node 24 in normal development/CI; `--engine-strict=false` is needed only if this workstation is
temporarily running Node 26 while refreshing dependencies. Do not use it in CI or Vercel.

After a successful Vercel deployment, run the unauthenticated, non-mutating smoke test from this
workspace:

```powershell
npm run deploy:smoke -- https://YOUR-CANONICAL-APP-ORIGIN
```

If the target is protected, set `VERCEL_AUTOMATION_BYPASS_SECRET` only in the local process running
the smoke command. The script checks liveness, security/no-index headers, unauthenticated session
denial, and invalid-HMAC rejection. It does not sign in or create a request.

## 8. Synthetic end-to-end acceptance

Keep the forms and workflows paused until the smoke test passes. Then:

1. Sign in as the director through the canonical HTTPS origin.
2. Replace any active supervisor/HR/director `example.test` address with a controlled real test inbox.
3. Assign an active manager to every department in **Settings > Workflow & routing**.
4. Confirm the selected global approval mode reloads from the database.
5. Publish the hosted notification workflow first, then both intake workflows.
6. Submit one synthetic full-day annual leave:
   - employee gets a receipt;
   - mapped/selected manager gets actionable mail;
   - director gets the correct informational stage;
   - manager approval changes the stage but is not final approval;
   - director approval creates the final state and correct annual-leave deduction;
   - calendar and Requests show the expected result.
7. Submit one synthetic timed excuse and verify its date, times, replacement state, department
   count, emails, and three-stage lifecycle.
8. Reject a synthetic request and verify it disappears from the calendar but remains in Requests
   history.
9. Change a test account email and confirm the new-address link, old-address alert, session
   revocation, and login with the new address.
10. Confirm the n8n 30-minute safety sweep can deliver a deliberately queued test notification.

Only after all checks pass should normal intake resume.

## 9. Monitoring, rollback, and operations

- Monitor Vercel function errors/latency, Supabase pooler clients and slow queries, n8n failed
  executions, Gmail quota, and queued/processing notification-outbox rows.
- Logs are sanitized to omit raw Postgres errors, SQL parameters, reasons, email addresses, and
  document URLs. Keep Vercel and n8n log access restricted and define retention.
- Set an uptime check on `GET /api/health`; it proves the function responds but intentionally does
  not expose or probe private database state.
- For an application regression, pause n8n and use Vercel's previous-deployment rollback. Do not
  reverse a database migration casually; prefer a reviewed forward fix unless the documented
  restore criteria are met.
- Rotate the ingestion secret with intake paused and update Vercel plus n8n together.
- Drain the notification outbox before rotating the notification secret. Rotation invalidates
  pending account-email confirmation tokens, so users may need to request a new link.
- Test backup restoration and the complete synthetic workflow on a schedule and after material
  schema/workflow changes.

Before replacing synthetic data with real staff data, complete the least-privilege database role,
tested backup/restore, privacy sign-off, production TLS/domain, account review, and operational
monitoring gates.
