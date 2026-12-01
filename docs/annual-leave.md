# Annual leave balances

The application gives each roster employee a **21-day entitlement for each
Gregorian calendar year**. Annual leave is accounted for in the database; the
browser never owns or calculates the authoritative balance.

## Counting policy

- The leave range is inclusive.
- Regular employees are charged for scheduled clinic workdays, Saturday
  through Thursday. Friday is excluded.
- Doctors are charged only for dates produced by their saved weekly or
  alternating attendance schedule.
- A doctor must have a saved schedule before an annual request can be accepted.
- Cross-year requests are split between the affected calendar-year accounts.
- Public holidays, carryover, hire-date proration, and fractional days are not
  modeled in this version.

Chargeable dates are snapshotted with the request. Later roster or schedule
changes therefore do not rewrite the request's accounting history.

## Approval behavior

- A pending request does not deduct days. It appears as pending demand.
- Direct Supervisor and HR approvals do not deduct days.
- The final approval writes the deduction in the same transaction as the
  request status, approval action, and status history.
- Final approval is rejected when any affected year has too few available
  days. Nothing is partially saved.
- Cancelling an approved request restores the exact original deduction.
- Rejection and cancellation of a pending request have no balance effect.
- Reopening starts a new approval cycle. A later final approval creates a new
  deduction for that cycle.
- An employee cannot have the same annual-leave date charged by two approved
  requests.
- A director may shorten or extend a pending or approved request with a
  required reason. The old date snapshot and ledger stay immutable in the
  prior cycle.
- Correcting approved dates restores the prior deduction and applies the new
  scheduled-day deduction atomically. If the new period is invalid,
  overlapping, or over balance, nothing changes.

The base entitlement is fixed at 21 days and cannot be edited directly. The
director also cannot silently approve a negative balance. If a balance needs a
correction, use **Annual leave > Adjust balance** first. The
adjustment requires a reason and is stored as an immutable ledger entry.

## Annual leave workspace

Managers and directors can open **Annual leave** from the primary navigation.
The workspace provides a year selector, employee and department filters,
entitlement, approved usage, pending demand, remaining days, and immutable
adjustment/deduction history. Manager access is read-only. Only directors can
record balance adjustments. Archived employees remain available for historical
review.

Viewers and the redacted calendar API never receive employee balance data.

## Production rollout

1. Pause the n8n intake workflow.
2. Back up the Supabase database.
3. Apply every missing migration in `supabase/migrations` in filename order,
   including `202607260004_annual_leave_balances.sql` and
   `202607260005_leave_request_date_changes.sql`.
4. Start or redeploy the application.
5. Open **Annual leave** and verify the current-year 21-day grants.
6. Submit a synthetic annual request and test supervisor review, HR balance verification, final approval,
   a director date correction, cancellation, and restoration.
7. Resume n8n intake.

The migration backfills category identity and accounting snapshots for linked
test requests. Reject and resubmit any legacy pending annual request that is
not linked to a durable roster employee or has no saved doctor-schedule
snapshot; it cannot receive final approval safely.
