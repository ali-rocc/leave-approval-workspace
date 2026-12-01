# Department creation and production Supabase

Department creation uses the existing PostgreSQL schema. This guide explains
the implementation and the form mappings that a deployment must configure.

## Database impact

The repository already stores departments in `public.departments`, with stable
text codes. Employees, memberships and requests refer to those codes through
foreign keys. They are not constrained to a fixed enum of department names.
Adding a department requires new records in existing tables, not new columns,
table replacement or rewriting old requests. This matches Supabase's standard
[relational table model](https://supabase.com/docs/guides/database/tables).

The application performs creation in one transaction:

| Record                                | Initial value or effect                                     |
| ------------------------------------- | ----------------------------------------------------------- |
| `departments`                         | Generated stable code, English name, active                 |
| `department_limits`                   | Color, warning threshold, maximum away, zero staff          |
| `department_manager_assignments`      | Existing insert trigger creates an unassigned routing entry |
| Existing employees and memberships    | Unchanged; staff are added separately through Employees     |
| Existing requests and balance records | Unchanged                                                   |

The server checks names and codes for duplicates under a transaction lock,
including inactive entries. The directory limit is 100 departments, matching
the settings payload limit. Creation rolls back if the expected supervisor
routing trigger is absent. No new migration was added for this feature.

Only a Director can create departments through the same-origin server endpoint.
Database credentials remain on the server; no browser database access or RLS
policy changes are required. Supabase explains why privileged credentials must
remain server-side in its [RLS documentation](https://supabase.com/docs/guides/database/postgres/row-level-security).

## Employee, approval and balance behavior

Assign a supervisor in **Workflow & routing**, then add staff through
**Employees**. The existing assignment API records supervisor changes in its
audit table. A valid form-selected supervisor continues to take precedence;
the department assignment is the fallback.

New departments use the existing non-doctor workweek for annual leave:
Saturday–Thursday, excluding Friday. A new department named after a clinical
specialty does not acquire the Doctors department's schedule-based leave rules.
Creating a department does not grant a department-specific leave allowance.
Employees continue to use the application's existing balance rules.

The demo's durable intake resolves employees using the roster. A matching
employee with an unfamiliar job title can therefore submit under their primary
department without adding another hard-coded job-title rule. For a secondary
department membership, the submitted `departmentCode` must identify that
membership. Unknown or ambiguous employees still need correction through the
existing intake validation process.

## Production n8n compatibility

The older leave and excuse normalizers under `n8n-local/code` contain fixed
department aliases and job-title mappings. In particular, the excuse normalizer
rejects an unknown explicit department or unfamiliar job title. A database-only
addition would therefore not be enough for all production form submissions.

For a future rollout using that older workflow, retain its Google Sheets Trigger,
IF branches, signing, credentials and Gmail delivery. Add the new department's
code/aliases and job-title match to **both** normalizers before adding the form
choice. For example, `Quality Assurance Specialist` must resolve to
`quality_assurance`. Verify the exact code in the deployed workflow export;
the files in this workspace may differ from the live copy. Add the corresponding
employees to the roster and assign the department supervisor in the app.

The current development workflow sends raw fields to durable intake and relies
on the roster, so the demo's creation feature does not require editing n8n.
Neither workflow automatically edits Google Form choices.

## A later production rollout

1. Compare the deployed app and hosted schema with the reviewed code. Confirm
   `departments`, `department_limits`, `department_manager_assignments`, its
   insert trigger, and `employee_department_memberships` exist. The relevant
   repository migrations include `202607250001`, `202607270013`, and
   `202607280016`.
2. Verify a usable database backup and test the feature against a staging copy.
   If the required existing schema is present, this feature needs only an app
   release. If dependencies are missing, review those specific migrations.
3. Review the production deployment diff separately from unrelated demo work.
   Do not push all pending development migrations solely to add departments.
   Supabase applies pending migrations in order using its migration-history
   table; see [migration deployment and tracking](https://supabase.com/docs/guides/deployment/database-migrations).
4. Deploy the reviewed server/UI changes, create the department, assign its
   supervisor, and add employees. Update only the required mappings in the
   older n8n workflow if production still uses it.
5. Add form choices last. Verify one leave and one excuse through the full
   approval route, including calendar display, supervisor access and balances,
   before opening the new choices to staff.

This is feasible for production Supabase without a schema redesign, subject to
checking the actual deployed schema and workflow. The demo tests cover unchanged
existing records, duplicate/concurrent creation, transaction rollback, employee
membership, supervisor scope, leave and excuse intake, calendar display and
annual-leave charge dates. Production was not deployed as part of this change.
