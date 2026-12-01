# Timed excuse request setup

Timed excuses use the same authenticated manager-to-director workflow, audit history, email outbox,
and Supabase database as leave requests. They are stored as a distinct `excuse` request kind so the
calendar can show separate leave and excuse counts without exposing the employee's reason or
replacement details.

For **V2 durable intake**, use [V2 submission intake and rollout](v2-submission-intake.md).
V2 saves invalid form responses in **Submission issues** and queues staff/applicant alerts.
The direct POST workflow in section 3 below is the legacy setup; do not activate it alongside
V2 for the same form rows.

## 1. Apply the database migration

For a new project, apply every ordered file in `supabase/migrations`. For an
existing project that already has timed excuses, apply
`202608030020_monthly_excuse_balances.sql` through the normal Supabase CLI
migration flow. The original request shape and fixed durations were introduced
by `202607250003_excuse_requests.sql`; do not replay an already-applied file.

Verify the result:

```sql
select code, name, duration_minutes
from public.leave_types
where code like 'excuse_%'
order by duration_minutes;

select code, name, color, max_away_per_day
from public.leave_categories
where code = 'excuse';
```

The first query must return four rows with durations `30`, `60`, `90`, and `120`. The second must
return one active-looking `Excuse` category row. The category's daily limit and color can later be
changed in **Settings > Categories**; those changes are saved in Supabase.

## 2. Prepare the Google Form

The workflow accepts these existing English questions:

```text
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

Keep the four `Excuse hours` choices exactly as follows:

```text
30 minute
1 hour
1 hour & 30 minutes
2 hours
```

The selected duration must equal the interval from **Time Out** to **Time In**. For example, `1
hour` with `09:00` and `10:00` is valid. In V2, `1 hour` with `09:00` and `10:30` is saved in
**Submission issues** for correction. The legacy n8n normalizer rejects it before it reaches the app.

An optional **Upload your Documents** file-upload question is supported for excuses. Google Forms
stores its uploaded file in Drive and supplies a Drive link; the application accepts HTTPS links on
`drive.google.com` or `docs.google.com` and shows the attachment link on the request detail screen.
Reviewers still need Drive permission to open the file.

The current production form uses **Start Excuse Time بداية وقت الاستئذان:** and
**End Excuse Time نهاية وقت الاستئذان:**. V2 accepts those as well as Time Out/Time In,
the bilingual employee name/email headers, and `Yes نعم` / `No لا` replacement choices.

Add this question if employees should explicitly select a manager instead of normally using the
department fallback:

```text
Direct Supervisor Email :
```

Use a dropdown whose choices are the email addresses of active **manager** accounts in the
application. Make it required only if every response must choose explicitly. A matching form
selection is the first routing choice. If the question is absent, blank, or does not match an active
manager, the application uses the active manager assigned to the employee's resolved department in
**Settings > Workflow & routing**. If neither route resolves, intake is still safe: the request is stored as
unassigned and an active director must assign or override it.

The resolved manager is snapshotted for the request's current approval cycle. Changing the
department assignment later does not silently move an in-progress request; reopening starts a new
cycle and resolves the route again.

Use `Job title مسمى الوظيفي` to route excuses through the same department-manager fallback as
leave requests. For example, `Doctor` maps to `doctors`, and the request is assigned to the active
manager configured for Doctors in **Settings > Workflow & routing**. The supported mappings are
Doctor/Dentist, Dental Assistant/Nursing, Radiology/X-Ray, Sterilization, Dental Laboratory,
Reception (including Administrator and Call Center), Accounting, and Inventory. V2 resolves
the employee against the app roster and saves unresolved identities or routing errors for review.
The legacy normalizer stops the n8n run when it cannot map a populated job title.

The application resolves an exact active roster employee before accepting an excuse. The submitted
job title helps disambiguate aliases and secondary-department memberships, but it cannot create an
unlinked excuse. If the submitted email is not linked to an active employee, intake returns
`UNKNOWN_EMPLOYEE`. This is intentional: monthly allowance entries must belong to one durable
employee account.

## 3. Import and connect the legacy n8n workflow

1. In n8n, choose **Import from File** and select
   `n8n-local/workflows/excuse-requests-google-sheets.json`.
2. Open **Google Sheets Trigger** and select the spreadsheet and response tab connected to the
   excuse form.
3. Open **HMAC SHA-256** and select the same Crypto credential used by leave intake. Its HMAC secret
   must exactly equal the application's `N8N_INGESTION_SECRET`.
4. Open **POST Excuse Request** and set the URL:
   - Local n8n in Docker: `http://host.docker.internal:3000/api/v1/excuse-requests`
   - Vercel: `https://YOUR-VERCEL-DOMAIN/api/v1/excuse-requests`
5. Run one manual execution with the sanitized fixture at
   `n8n-local/fixtures/google-sheets-excuse-trigger.sample.json`.
6. Publish the workflow only after **POST Excuse Request** returns `201 Created`.

Do not type the ingestion secret into a Code node or commit it to the workflow JSON. n8n's encrypted
Crypto credential owns the secret, and the workflow sends a fresh timestamp and HMAC signature for
every request.

## 4. Test the complete lifecycle

1. Submit one excuse using a placeholder employee whose email exists in **Settings > Employees**.
2. Open **Requests**, select **Excuse** in the Type filter, and confirm the date, Time Out, Time In,
   duration, replacement availability, and reason.
3. Sign in as the manager selected by the form or resolved from the department fallback and approve
   it. Its durable state becomes **Manager approved -
   awaiting director**; it is not final yet.
4. Sign in as a director and approve it. Its durable state becomes **Director approved**.
5. Open the calendar date. Confirm the separate **Excuse** count, the department count, and the
   timed event card.
6. Reject a second placeholder request. It must disappear from the calendar while remaining
   searchable in **Requests > All / history**.
7. If the email-outbox workflow is active, confirm that the submitted employee email receives one
   link-free receipt saying the excuse was received. Confirm that supervisor, HR, and director review emails
   open the secure request screen. Opening a reviewer link never records a decision by itself; the
   signed-in reviewer must confirm it.

No special branch is needed in the n8n email workflow for this fallback. Supabase places the
resolved address in `recipientEmail`, and the existing Gmail node sends every claimed job to that
address.

Pending and approved excuses count toward daily coverage according to **Settings > General > Count
pending toward limits**. Directors can change the Excuse category limit and color in Settings; the
values persist in Supabase and are not browser-only preferences.

## Monthly allowance

Each roster employee receives a fresh **240-minute (4-hour) allowance for every calendar month**.
The month is determined by the excuse date in the `Asia/Riyadh` business calendar, not by the date
on which a reviewer makes a decision. Unused minutes do not carry into another month.

- Pending requests appear as projected minutes, but do not consume the balance.
- Direct Supervisor and HR approvals do not consume the balance.
- Final approval records an immutable debit for the exact 30, 60, 90, or 120-minute request.
- If final approval would exceed the available balance, it is rejected with
  `INSUFFICIENT_EXCUSE_BALANCE`; the request remains pending and no partial debit is written.
- Cancelling an approved excuse records an exact credit. Rejection does not change the balance.
- Reopening preserves the old ledger and starts a new approval cycle; a later final approval writes
  a new debit for that cycle.
- All signed-in roles can open **Excuse allowance**. Directors can add a noted, audited adjustment;
  managers and viewers have read-only access.

The allowance is separate from the daily coverage limits on the calendar. Coverage limits answer
“how many people may be away that day”; the monthly ledger answers “how much excuse time this
employee has left.”
