# Leave Approval Workspace

I built this workspace to make staff leave and short absence requests easier to manage. It brings requests, approvals, department coverage, and leave balances into one place, so supervisors, HR, and directors can work from the same record instead of chasing messages and spreadsheet updates.

The original use case was a clinic team. The application still includes clinic-oriented department defaults, doctor schedules, and a Medical Director role. This public version uses synthetic staff and neutral branding so others can try it and adapt the configuration for their own team.

## Features

- A leave and timed-excuse calendar with department coverage warnings and working schedules.
- Viewer, Direct Supervisor, HR Manager, and Medical Director accounts with role-scoped access.
- Supervisor, HR, and director review with audited decisions and corrections; legacy one-step records remain supported internally.
- Annual leave balances and monthly excuse allowances.
- Signed n8n intake, repeated-submission detection, and a queue for submission corrections.
- Employee records, department memberships, supervisor assignments, and leave categories.
- Excel exports for individual employees, selected employees, or the full registry, available to HR managers and directors.
- An email outbox for receipts, approval links, decisions, account confirmations, and optional birthday greetings.

## Workflow and integrations

```text
Google Forms → Google Sheets → n8n → signed Next.js API → PostgreSQL
                                              ↑
                            authenticated calendar and review pages
                                              ↓
                              notification outbox → n8n → email
```

The app uses Next.js, React, TypeScript, and PostgreSQL. Supabase is the supported hosted database path. The browser uses the app's APIs and never receives database credentials. Accounts and sessions are managed by the application, not Supabase Auth.

Google Forms and Sheets are external intake services. n8n templates are included, but you must create your own forms and sheets, map columns, configure Google OAuth and signing credentials, and connect your email provider. Attachments are Google Drive links; the app does not upload files or grant Drive access. Vercel and Docker are deployment options.

## Try it locally

Requirements: Git, Node.js **24.x**, npm **11+**, and Docker with Compose v2. Docker Desktop should be running on Windows or macOS. Port 3100 must be available, or change `DEMO_PORT` in `.env.demo` after preparation.

```sh
git clone https://github.com/ali-rocc/leave-approval-workspace.git
cd leave-approval-workspace
npm run demo:prepare
npm run demo:start
```

No host dependency installation is needed for this demo; the Docker build runs `npm ci`. On Windows, `Start Development.cmd` and `Start Docker.cmd` start the same demo.

1. Open <http://localhost:3100> and sign in as `director@example.test`, using `DOCKER_ADMIN_PASSWORD` from the generated `.env.demo`.
2. Choose a new password when prompted. `.env.demo` retains the original bootstrap password; the database stores your new password hash.
3. Review synthetic employees and departments in People and Settings. Configure accounts, supervisor routing, schedules, and balances before connecting your own intake.

For automated first-use verification, run `npm run demo:smoke` before changing the password yourself. It exercises login, required password change, signed sample intake, request review, and calendar access. It saves its new demo password in ignored `.local-development/demo-login.json` so the check can be repeated.

The demo has its own Compose project and database volume. Its runtime network blocks external traffic; notification wake-ups go to a local receiver that does not send email. There is no Google polling, SMTP connection, or dependency on an existing database or n8n account. Synthetic notification jobs remain queued.

```sh
npm run demo:stop
```

Stopping preserves the demo database. To intentionally erase **only demo data**, run `docker compose --project-name leave-approval-demo --env-file .env.demo -f compose.demo.yaml down --volumes`.

## Development and hosted setup

For a Node.js development server, install Node 24, run `npm ci`, copy `.env.example` to `.env.local`, and configure a separate database before `npm run dev`. Do not use a live organization database for development or tests.

Apply **all** ordered migrations in `supabase/migrations/` to a new Supabase project with the Supabase CLI. See [database setup](docs/supabase-setup.md). The demo applies these migrations automatically to local PostgreSQL. `database/migrations/` contains SQLite regression fixtures, not the application database.

| Setting                        | What to configure                                                                                     |
| ------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `SUPABASE_DATABASE_URL`        | Server-only Supabase transaction-pooler URL, with its password URL-encoded.                           |
| `SUPABASE_CA_CERT_BASE64`      | Your project's PEM CA certificate encoded as base64; required for hosted production TLS verification. |
| `APP_BASE_URL`                 | The exact browser origin; use HTTPS for hosted deployments.                                           |
| `APP_TIME_ZONE`                | IANA timezone; defaults to `Asia/Riyadh`.                                                             |
| `N8N_INGESTION_SECRET`         | Unique random secret of at least 32 characters shared with intake signing.                            |
| `N8N_NOTIFICATION_SECRET`      | A different random secret for the notification worker.                                                |
| `N8N_NOTIFICATION_WEBHOOK_URL` | Your active n8n notification webhook.                                                                 |

Keep these settings server-side; never prefix them with `NEXT_PUBLIC_`. Generate your own secrets. The advanced `compose.yaml` stack additionally requires `POSTGRES_PASSWORD`, `N8N_ENCRYPTION_KEY`, and `DOCKER_ADMIN_PASSWORD` in an explicitly selected private environment file. It is separate from the isolated demo and can connect to external services.

After database setup, bootstrap the first director:

```sh
npm run user:bootstrap -- director@example.test "Sample Director"
```

Use an address you control for a real deployment. The command prints a temporary password once; change it at first login. Create other accounts and assign department supervisors in Settings. Replace or archive the synthetic roster before organizational use.

## Connecting intake and email

See [the n8n guide](docs/n8n-workflow.md), [durable intake](docs/v2-submission-intake.md), and [email approvals](docs/email-approval.md). Templates under `n8n-local/workflows/` and `n8n-local/v2/` are inactive and use placeholder settings. Choose either the appropriate legacy intake or durable V2 workflow for a sheet; do not run both against the same rows.

Import templates into your n8n instance, select your sheet and OAuth credentials, replace app URLs, set HMAC and notification authentication, and configure email delivery. Register intake sources and department mappings as described in the guides. Test with synthetic records and a captured test inbox before activating polling. Rebuild generated templates after changing their code:

```sh
npm run n8n:build
```

For deployment, see [Vercel setup](docs/vercel-deployment.md) and [approval configuration](docs/secure-approval-workflow.md). Configure HTTPS, backups, monitoring, and service access yourself. Historical upgrade procedures in maintenance guides apply only to existing installations; fresh installations apply the complete migration directory.

## Testing

```sh
npm ci
npm run verify
npm run release:check
```

`verify` checks formatting, TypeScript, ESLint, tests, and a production build. Tests use synthetic fixtures and in-memory SQLite where appropriate. PostgreSQL suites are skipped unless explicitly supplied isolated local databases named `leave_smoke`, `intake_smoke`, and `service_leave_smoke`. Those suites rebuild their database schemas; never supply a live database.

`demo:smoke` verifies the built application against the isolated demo. [Release verification](docs/release-verification.md) records the checks actually performed. `release:check` checks tracked paths, credential patterns, workflow exports, script targets, and local Markdown links; it is an additional check, not a guarantee that arbitrary new data is safe to publish.

## Limitations and defaults

- This is a single-organization workspace with application-managed accounts and clinic-oriented roles. It does not implement payroll, SSO, or a general employee self-service submission portal.
- The interface is English. Intake recognizes selected English and Arabic form labels; custom forms need mapping.
- The seeded workweek starts Saturday and excludes Friday. Review schedules, capacity, categories, entitlements, and allowances for your organization. These are application policies, not a claim of legal compliance.
- Service-year leave, request review groups, and employee department editing are pilot features guarded for a separately configured Supabase test stack. They are disabled in the default demo and ordinary hosted production setup.
- Email depends on a running, configured n8n worker. The isolated demo does not exercise Google OAuth or actual email delivery.
- Fresh installations are the supported starting point here. Do not apply these sanitized migration files over a private installation with different migration checksums.

## Project layout

| Directory              | Purpose                                                     |
| ---------------------- | ----------------------------------------------------------- |
| `src/app/`             | Pages, components, and authenticated APIs                   |
| `src/lib/`             | Domain rules, authentication, database access, integrations |
| `supabase/migrations/` | PostgreSQL schema and synthetic seeds                       |
| `database/migrations/` | SQLite regression fixtures                                  |
| `n8n-local/`           | Workflow code, templates, sample form data                  |
| `scripts/`             | Setup, administration, generation, verification             |
| `docs/`                | Feature, integration, deployment, maintenance guides        |

Private environments, databases, exports, backups, recordings, and generated output are excluded. This public repository starts with fresh history and a GitHub noreply author identity.
