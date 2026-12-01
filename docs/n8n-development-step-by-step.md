# Set up the development Google Form and Gmail workflows

> Advanced maintenance workflow. For a fresh checkout, start with the isolated
> [demo in the README](../README.md#try-it-locally). These procedures require
> separately configured service accounts and, where stated, your own private exports.
> Private exports and generated credentials are intentionally not included.

This guide is for the development app at http://localhost:3000 and n8n at
http://localhost:5679. Its database is the local Postgres container on port 54322.
The production application, production database, and original workflow exports
are separate from this setup.

For the separate Supabase test app on **port 3001**, use the published
**TEST - Supabase** workflows described in
[the test-copy guide](supabase-test-copy.md#google-form-responses-and-submission-issues-on-port-3001).
The DEV workflows in this guide target port 3000. When using a separate test
stack, keep any Gmail sender inactive until its recipient handling is verified.

The development copies build on these two supplied files:

- `n8n-local/workflows/Unified Leave + Excuse - Google Sheets Intake (IF Routing).json`
- `n8n-local/workflows/Leave Approvals - Email Outbox Delivery.json`

The first keeps the Google Sheets Trigger, IF, and separate leave/excuse branches.
The second keeps Notification Webhook → Claim Email Jobs → Expand Claimed Jobs →
Send Approval Email (Gmail) → Acknowledge Delivery. A 30-minute safety sweep also
wakes the email worker. Recovery of saved submissions runs every minute.

Valid submissions enter Supervisor → HR → Director approval. Invalid answers are
saved in **Submission issues**, where HR or a director can correct and retry them.
The recovery workflow retries technical processing failures; it does not correct
bad answers or approve requests.

**1. Open the development stack.**

Start Docker Desktop and follow the explicit setup commands in
[the n8n development section](v2-submission-intake.md#local-development-on-this-computer).
The Windows launchers start the simpler isolated demo instead. Open
http://localhost:5679 and create or sign in to your own n8n owner account. The app accounts in `.local-development/login.txt` are for the
calendar app, not for n8n.

**2. Find the installed workflows.**

The development installer imports:

| Workflow                                            | Your remaining setup                                                  |
| --------------------------------------------------- | --------------------------------------------------------------------- |
| DEV - Unified Leave + Excuse - Google Sheets Intake | Connect Google Sheets Trigger; select your development response sheet |
| DEV - Leave Approvals - Gmail Outbox Delivery       | Connect Gmail; choose a controlled test inbox                         |
| V2 - Recover Saved Submissions                      | Already uses the local signing credential                             |

The Sheets and Gmail workflows remain unpublished until their Google connections
are ready. `LOCAL - Captured Email Delivery` is disabled by the Gmail installer.
The Mailpit container may remain running, but it no longer sends/captures the
application's notifications through that disabled workflow.

If you need to install this setup again on a fresh development instance, run in
PowerShell from `C:\Projects\leave-approval-workspace`:

```powershell
node --env-file=.env.development scripts/install-development-n8n.mjs
```

It checks port 5679 and that the app uses the local `postgres` service. If the Gmail
copies already exist it stops, preserving your edits. Only use `--replace` when
you intend to reset their Google credential and sheet selections.

Individual files are generated in `.local-development/n8n/`:
`unified-google-sheets.json`, `email-outbox.json`, and `recover-submissions.json`.
For manual import, open a new workflow, then its three-dot menu → **Import from
File**. Do not import `credentials.json` as a workflow or import the separate
`production-v2` bundle for these steps. [n8n import instructions](https://docs.n8n.io/workflows/export-import/)

**3. Make a development copy of the Google Form.**

Open the existing Google Form's editor, use its menu to make a copy, and name it
`Leave and Excuse - Development`. Keep the questions and bilingual labels. Open
the copied form's **Responses** tab, click the Sheets icon, and create a new
response spreadsheet. This gives testing its own responses and does not change
the live form. The Google account connected to n8n must be able to access this
new spreadsheet. [Google Forms response destination](https://support.google.com/docs/answer/2917686)

Use the response sheet without sorting, deleting, or editing submitted answers;
correct saved submissions in the app. Use Riyadh time. Register the source with
the date display order your sheet uses: `DMY` for `18/11/2026`, or `MDY` for
`11/18/2026`. The current development sheet uses **DMY**. This setting applies to
the submission timestamp as well as leave/excuse dates; ISO dates also work.

**4. Create the Google connection for the trigger.**

Open **DEV - Unified Leave + Excuse - Google Sheets Intake**, then double-click
**Google Sheets Trigger**. Under its credential selector choose **Create new**.
The required type is **Google Sheets Trigger OAuth2 API**. The existing
`Google Sheets account` uses the regular Sheets-node credential type and does not
appear in this trigger's selector.

The development OAuth Redirect URL should be:

```text
http://localhost:5679/rest/oauth2-credential/callback
```

Copy the URL shown by n8n. The external port is 5679; 5678 is the internal Docker
port. The callback is generated by n8n's configuration, not an editable field.

Open [Google Cloud Console](https://console.cloud.google.com/) using the Google
account responsible for this integration. You can reuse your existing OAuth
project/client if you have access to it, adding this development redirect URL
alongside its existing redirect URLs.

If creating a new project, select **New project** and name it `Leave Calendar Dev`.
In **APIs & Services → Library**, enable **Google Sheets API**, **Google Drive
API**, and **Gmail API**. Sheets requires Drive as well.
[n8n Google credential guide](https://docs.n8n.io/integrations/builtin/credentials/google/oauth-single-service/)

Under **Google Auth Platform → Branding**, configure an app name, support email,
and contact email. Choose **Internal** for accounts within your eligible Google
Workspace organization, or **External** for personal Gmail. For External testing,
add the Google accounts you will connect under **Audience → Test users**.
[Google consent setup](https://developers.google.com/workspace/guides/configure-oauth-consent)

Under **Google Auth Platform → Clients**, create an OAuth client with application
type **Web application**. Add the callback above under **Authorized redirect
URIs**, then create the client. [Google client setup](https://developers.google.com/workspace/guides/create-credentials)

Copy its **Client ID** and **Client Secret** into the corresponding n8n credential
fields. Click **Sign in with Google**, choose the account with access to the
development sheet, and finish the connection. Save the credential as
`DEV Google Sheets Trigger`. These are Google OAuth values, not the app's HMAC
secret. [n8n connection steps](https://docs.n8n.io/integrations/builtin/credentials/google/oauth-single-service/)

For an External Google app left in Testing, these authorizations expire after
seven days; reconnect during testing. Before unattended ongoing use, configure
the appropriate Internal/Production status and any verification Google requires.
[Google audience and token expiration](https://support.google.com/cloud/answer/15549945)

**5. Select your development response spreadsheet.**

Back in **Google Sheets Trigger**, select `DEV Google Sheets Trigger`. Change
**Document** from **By ID** to **From list** and select the new development response
spreadsheet. Select its response tab under **Sheet**. If you prefer By ID, use the
spreadsheet ID and numeric tab gid described in step 6.

Keep **Event = Row Added** and polling every minute. Both **HMAC Leave SHA-256**
and **HMAC Excuse SHA-256** should already select `LOCAL V2 Intake Signing`.
Both POST nodes are already directed to the development app at `http://app:3000`.
Leave those node URLs, headers, and body expressions as prepared.

**6. Register that development sheet once.**

Open the new response spreadsheet. Its address looks like:

```text
https://docs.google.com/spreadsheets/d/SPREADSHEET_ID/edit#gid=WORKSHEET_GID
```

The spreadsheet ID is the part between `/d/` and `/edit`. The worksheet gid is
the number after `gid=` for the response tab. It is not the tab's name.

In PowerShell, from this project directory, replace the two uppercase placeholders:

```powershell
node --env-file=.env.development scripts/intake-source.mjs --local development-unified-form "Development request form" SPREADSHEET_ID WORKSHEET_GID unified trigger --date-order=DMY
```

Expected output: `Registered development-unified-form for Google Sheets Trigger
responses.` This writes only to local Postgres. `development-unified-form` already
matches the source ID in both prepared branches. `trigger` is literal text: this
version uses Google Sheets Trigger and needs no first-new-row number or checkpoint
configuration. If the command reports an existing source, do not reset or delete
it; verify that it is registered for the same sheet and trigger mode.

**7. Connect Gmail.**

Open **DEV - Leave Approvals - Gmail Outbox Delivery**, then **Send Approval Email**.
Create a **Gmail OAuth2 API** credential. Use your Google OAuth client's Client ID
and Client Secret, with the same development callback. Click **Sign in with
Google** and choose the mailbox that should send these development messages.
Save it as `DEV Gmail` and select it in the node.

The Gmail API must be enabled in the OAuth project. This is a Google login, so
you do not put a Gmail password in the node.
[n8n Gmail connection](https://docs.n8n.io/integrations/builtin/credentials/google/oauth-single-service/)

**8. Choose the test inbox and check the existing connections.**

For the first development test, change **To** in **Send Approval Email** from
Expression to Fixed and enter **your own real test inbox**. All development
notifications will then arrive there, including messages whose intended recipient
is a seeded `@local.test` account. Keep Subject and Message as their expressions.
The original production recipient expression is `{{ $json.recipientEmail }}`;
restore that in this development copy only after configuring real controlled
addresses for the development employee and staff accounts.

Verify these selections; the installer sets them for you:

| Node                                                           | Credential                 |
| -------------------------------------------------------------- | -------------------------- |
| HMAC Leave SHA-256 / HMAC Excuse SHA-256                       | LOCAL V2 Intake Signing    |
| Recovery: Sign recovery                                        | LOCAL V2 Intake Signing    |
| Notification Webhook / Claim Email Jobs / Acknowledge Delivery | LOCAL V2 Notification Auth |
| Send Approval Email                                            | DEV Gmail                  |

If recreating credentials manually, the **Crypto → HMAC Secret** is the value of
`N8N_INGESTION_SECRET` from `.env.development`. The **Header Auth** credential has
Name `Authorization` and Value `Bearer ` followed by `N8N_NOTIFICATION_SECRET`
from that same file. The installer has already created these; no copying is
needed now. Google Client ID/Secret, HMAC secret, and notification secret serve
different purposes.

The app already wakes the email worker at
`http://n8n:5678/webhook/leave-approval-notifications` inside Docker. n8n reaches
the app at `http://app:3000`. Your browser uses localhost ports 5679 and 3000.
These different addresses are intentional. Development templates save successful,
failed, and manual executions so you can inspect each run in **Executions**.

**9. Publish and submit one test.**

Publish the Gmail workflow after connecting Gmail and setting your test inbox.
Publish the unified intake after connecting the trigger, choosing the sheet,
and registering the source. Keep **V2 - Recover Saved Submissions** active.
Publishing enables scheduled triggers and production webhook URLs in this
development n8n instance; saving a draft alone does not start them.
[n8n publishing](https://docs.n8n.io/workflows/publish/)

Open http://localhost:3000 and sign in using `.local-development/login.txt`.
Through the copied Google Form submit:

- Employee: `Local Sample Applicant`
- Employee email: `applicant@local.test`
- Job title/department: Nursing
- Supervisor: `supervisor@local.test`
- A valid leave or excuse with the required reason, dates and times

If those answers are absent from dropdowns, add them to the **development form**.
Wait for the next one-minute trigger poll. The request should enter the app's
approval workflow, and messages should reach the test inbox chosen in step 8.
Open emailed localhost links on this computer; localhost on a phone refers to
the phone itself.

Submit another test with an app-invalid answer the form permits, such as an excuse
duration that disagrees with the time interval. It should appear in **Submission
issues**. Sign in as local HR, correct it with a note, and retry. Test the existing
Supervisor → HR → Director approval sequence with the local staff accounts.

**10. Understand retries and common errors.**

If valid forms show date errors, check the source's date order. The November 16
development fix sets `development-unified-form` to `DMY`. Existing date failures
need **Retry** in the app after this configuration fix; use a note such as
`Source date format corrected to day/month/year`. Do not edit the original Google
Sheet answers to retry them. Dismissed submissions stay dismissed.

Every response is retained as a receipt for troubleshooting. Valid responses
become **Processed** and create an approval request. The default **Open** filter
shows unresolved responses; **All** also shows processed and dismissed history.

If executions are missing, open each development workflow's three-dot menu →
**Settings**. Set **Save successful production executions** and **Save failed
production executions** to **Save**, and enable **Save manual executions**.
Here “production executions” means published runs inside the development n8n.
For the three already-installed development workflows, this helper backs up and
updates only those settings and restarts local n8n:

```powershell
node scripts/enable-development-executions.mjs
```

Refresh the editor afterwards. New runs will be available in **Executions**;
previously unsaved execution details cannot be recovered by enabling this setting.
[n8n execution settings](https://docs.n8n.io/workflows/settings/)

If publishing Gmail reports **Conflicting Webhook Path** owned by
`LOCAL - Captured Email Delivery`, first ensure that worker is unpublished. If it
is already unpublished, n8n 2.31.5 may still have its old webhook registration.
From this project directory run:

```powershell
node scripts/repair-development-webhooks.mjs
```

Refresh n8n and publish Gmail again. This helper checks the development instance,
backs up the stale registration, and removes only the notification webhook entry
belonging to the unpublished Mailpit worker. It preserves your Gmail settings and
Google credentials. The installer also performs this cleanup when switching
between Gmail and Mailpit.

This version intentionally keeps your Google Sheets Trigger. It has no physical
row replay checkpoint. Saved technical failures are retried by recovery. A failure
before receipt (Google login, network, authentication) still needs a successful
trigger retry/re-execution. Identical permitted answers including the form
timestamp share one receipt; changing source answers can create another identity.

| Symptom                               | Check                                                                                                             |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `redirect_uri_mismatch`               | Google client includes the exact callback n8n displays, with port 5679                                            |
| No trigger credential available       | Create **Google Sheets Trigger OAuth2 API**, not the regular Sheets-node credential                               |
| `UNKNOWN_SOURCE`                      | Complete step 6 and use `development-unified-form`                                                                |
| `SOURCE_MODE_MISMATCH`                | Register this source with literal `trigger`, not a starting row number                                            |
| Signature/authorization error         | Select local signing/header credentials, not production credentials                                               |
| No Gmail delivery                     | Connect Gmail, set a real test inbox, publish its workflow, and check for an error; an empty outbox sends nothing |
| Submission issues instead of approval | Inspect the saved field errors and correct the submission in the app                                              |

For automated tests that specifically check Mailpit capture, use the installer's
explicit `--mailpit` option, then run `scripts/smoke-intake-development.mjs` with
`.env.development`. That option disables the Gmail and unified-trigger copies.
It is separate from the Gmail walkthrough above. The database-only test command
`node --env-file=.env.development scripts/test-intake.mjs` uses disposable local
databases and needs neither Gmail nor Mailpit.

**11. Add a leave category in the demo.**

Sign in at http://localhost:3000 as the local Director. Open **Settings → Leave
categories → Add category**. Enter an English name such as `Training Leave`,
choose a color and planning limits, then click **Create category**. Creation saves
immediately; **Save changes** saves subsequent edits to the category list.

Add the same English name to the **development** Google Form's leave-category
choices. An Arabic translation may follow the English name, as in the existing
form. The development intake resolves categories from the database, so it does
not need another category mapping or credential change in n8n. Creating a category
in the app does not automatically edit the Google Form.

Custom categories use the usual Supervisor → HR → Director approval process.
The daily and request-length limits are calendar planning warnings, not automatic
rejections or separate leave balances. The Leave Registry filter includes custom
categories and keeps inactive ones available for historical searches.

To stop new submissions for a category, clear **Active** and click **Save changes**;
also remove its option from the development form. Existing requests remain intact.
Annual Leave and Excuse must stay active. Category codes stay fixed, and duplicate
or equivalent names are rejected. This feature uses the existing category table
and requires no new database migration.

**12. Add a department in the demo.**

1. Sign in at http://localhost:3000 as the local Director.
2. Open **Settings → Department limits → Add department**.
3. Enter an English name such as `Quality Assurance`, select a color, and set
   **Warn when people away reaches** and **Maximum people away per day**. The
   warning threshold must be no higher than the maximum.
4. Click **Create department**. It saves immediately and starts with zero staff.
   Use **Save changes** for later edits to its color or coverage limits.
5. Open **Workflow & routing** and select the department's Direct Supervisor.
   If the person has no account yet, create an active Direct Supervisor in
   **Users**, then return to assign them.
6. Open **Employees**, choose the new department, and add its employees with
   their correct names and email addresses. Staff counts update from the roster.
7. Add any needed employee/job-title choices to the **development Google Form**.
   For example, use `Quality Assurance Specialist` for an employee whose primary
   roster department is Quality Assurance. The demo intake resolves an unfamiliar
   job title through the matching employee's roster department. Use the roster
   name/email, especially if two people have similar names. If an employee belongs
   to multiple departments, an unfamiliar job title uses their primary department;
   an integration must send the exact `departmentCode` to select another membership.
8. Submit a valid test through the development form and check the department and
   supervisor on the resulting request. A valid supervisor email in the form
   still takes precedence over the department's fallback supervisor.

Department creation adds the directory entry, coverage limits and an unassigned
supervisor-routing record together. It does not move employees, rewrite existing
requests, or change existing balances. New departments use the existing
non-doctor annual-leave workweek (Saturday through Thursday); doctor schedules
remain specific to the Doctors department. Coverage thresholds are planning
warnings, not automatic request rejections. The Leave Registry lists new
departments immediately, including before their first request.

Creating a department does not edit the Google Form or production n8n. Production
feasibility, database dependencies and the small older-workflow mapping change
are explained in [Department creation and production Supabase](department-creation-production.md).
