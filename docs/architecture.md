# Architecture

## Context and data flow

```text
Google Form -> Google Sheet -> n8n -> signed HTTPS request -> Next.js API
                                                        -> Supabase Postgres
Browser -> secure session -> role-scoped Next.js APIs -> Supabase Postgres
                                            -> English LTR calendar/requests
app webhook -> n8n email worker -> signed outbox API -> email provider -> secure review link
                    ^-- 30-minute recovery sweep for stranded durable jobs
```

Google Sheets is an intake source and operational log. Supabase Postgres is the application's
authoritative state after ingestion. Browser code never receives database credentials or executes
SQL directly.

## Deployment boundary

Next.js can run on Vercel because durable data is stored in managed Postgres rather than the
function filesystem. The application uses Supabase transaction-pooler connections with prepared
statements disabled, certificate-authenticated TLS, a bounded `postgres.js` pool that owns socket
reconnection, and short server-side transactions. It does not destructively recycle the shared
pool from a preflight probe. Vercel Functions run in Singapore near the current Supabase region.

`SUPABASE_DATABASE_URL`, `SUPABASE_CA_CERT_BASE64`, and
`N8N_NOTIFICATION_WEBHOOK_URL` are server-only. n8n receives separate HMAC intake and notification
secrets, but never receives the database URI. Production links, session cookies, and the
Vercel-to-n8n webhook require HTTPS and one canonical browser origin.

## Application boundaries

- `src/lib/domain`: framework-independent parsing and business rules.
- `src/lib/config`: validated server configuration.
- `src/lib/database`: server-only Postgres connection and focused repositories.
- `src/app/api/v1`: authenticated and signed HTTP adapters.
- `src/app`: English LTR calendar, requests, login, password change, and director settings UI.
- `supabase/migrations`: ordered Postgres schema and synthetic reference data.
- `n8n-local`: intake and email-outbox workflow sources and exports.
- `database/migrations`: legacy SQLite fixtures retained only for transition tests.

## Database model

`departments`, `leave_types`, and `leave_categories` own stable codes and editable English display
names. A `leave_request` stores one inclusive start/end interval, selected supervisor email, direct
supervisor assignment, approval cycle, and optimistic-lock version. New requests use the fixed
Direct Supervisor -> HR Manager -> Medical Director workflow. The legacy approval-mode column is
retained so completed audit history remains intelligible.

Status transitions, immutable approval actions, attributed history, and notification-outbox rows
are written transactionally. An identical n8n retry returns the existing request; different content
using the same external key returns a conflict.

Each final approval, rejection, or cancellation also creates one idempotent applicant-notification
job in that transaction. It targets the email submitted with the request and exposes only the final
status, request type/dates, and the immutable reviewer note; n8n remains a generic delivery worker.

The employee directory owns stable employee IDs, aliases, optional email addresses, a primary
department, additional department memberships, and doctor schedules. Submitted names are resolved
against active directory records so display-name variants do not create a second employee identity.
Staff totals and fallback manager routing use memberships; a leave request snapshots one resolved
department, while annual leave remains one balance per employee under the primary department.

## Security model

- n8n signs timestamp plus raw request body with HMAC-SHA-256.
- Named accounts use scrypt password hashes and random salts.
- Opaque 12-hour sessions are stored only as SHA-256 hashes.
- Viewer, Direct Supervisor, HR Manager, and Medical Director scopes are enforced by every private
  API.
- Browser mutations require same-origin validation.
- Cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` in production.
- Authenticated responses use `private, no-store`.
- Calendar events exclude email, reason, notes, supervisor, documents, and audit details.
- Supporting-document links remain subject to their provider's permissions.
- Supabase row-level security is enabled without browser-facing policies; only server routes access
  domain tables.

## Calendar strategy

The custom month grid uses an English locale, LTR direction, and a Saturday-first six-day workweek.
Visible-range queries include only pending and approved requests. Doctor leave is projected only
onto that doctor's scheduled attendance days, and Friday remains excluded.

## Time handling

- ISO date strings represent local business calendar dates.
- `HH:MM` values represent local wall-clock time.
- Audit and submission instants use normalized UTC timestamps.
- `APP_TIME_ZONE=Asia/Riyadh` controls operational date rules.
