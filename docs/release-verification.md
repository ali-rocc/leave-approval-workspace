# Public release verification

The release was prepared from the current application source with fresh Git history and a GitHub noreply author. Local credentials, databases, backups, execution history, private workflow exports, business metrics, and prior Git history are not included.

The public copy retains the regression fixtures and maintenance tools. Superseded project-progress notes, a generated repository tree, organization branding, and broken commands for unshipped private tools were removed. Hosted project identifiers and machine-specific examples were replaced with synthetic configuration.

## Isolation

Verification uses a separate Node 24 installation in Docker and a new PostgreSQL volume. The app, database, and notification receiver use an internal network. A small gateway exposes only the demo app on loopback. No customer database, Google account, live n8n worker, or email provider is used.

## First-use acceptance

`npm run demo:smoke` checks health, unauthenticated API denial, first login, mandatory password change, role-account creation, signed request ingestion, idempotent replay, viewer action denial, supervisor review, HR review, director approval, calendar access, and rendering of the main pages. Its fixtures use reserved test addresses. Notification wake-ups are acknowledged locally without delivering email.

## Results

- A clean Docker build installed the exact lockfile with Node 24 and built Next.js 16.4.6 without local environment files.
- Formatting, TypeScript, and ESLint passed. The default test run passed 616 tests; the 24 opt-in PostgreSQL tests were then exercised against separate disposable databases and passed.
- The first-use acceptance script passed against the final production image, including all three approval stages.
- `npm audit` in the clean container reported zero vulnerabilities after compatible dependency updates.
- Gitleaks scanned the staged release without findings. An additional comparison against local environment secrets found no matching private values in the published source. Local links, package script targets, and workflow-export state passed the release check.
- The original history was reviewed separately and was not imported. The public repository has only sanitized release commits.

## Scope and remaining setup

Google OAuth, external Google Forms/Sheets polling, live email delivery, and a hosted Supabase/Vercel deployment require the adopter's own configuration and are not exercised by the local demo. Pilot features gated to the separate Supabase test stack remain disabled in the normal demo. No production-readiness or regulatory-compliance certification is implied.
