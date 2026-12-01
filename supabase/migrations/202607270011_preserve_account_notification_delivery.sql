-- Preserve every still-current approval notification when an account changes
-- its sign-in email. Migration 010 cancelled old-address jobs and relied on an
-- older trigger that only recreated assigned-manager work in the two-stage
-- workflow. That could lose director and direct-mode notifications.

create or replace function public.cancel_stale_account_notification_delivery()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if old.email is not distinct from new.email then
    return new;
  end if;

  -- Approval mail follows the authenticated account. Invalidate an active
  -- lease before requeueing so an acknowledgement for an old-address payload
  -- cannot mark the retargeted job sent. A worker that fetched that payload
  -- immediately before this transaction committed may still send the stale
  -- copy once; the current-address copy remains deliverable.
  update public.notification_outbox
  set recipient_email = lower(new.email),
    status = 'queued',
    attempts = least(attempts, max_attempts - 1),
    available_at = now(),
    claimed_at = null,
    claimed_by = null,
    lease_token = null,
    lease_expires_at = null,
    last_error = null
  where recipient_user_id = new.id
    and recipient_email = old.email
    and status in ('queued', 'processing')
    and event_type in (
      'manager_review',
      'director_review',
      'director_submission_notice',
      'unassigned_request'
    );

  -- Account verification is intentionally pinned to the requested new
  -- address, and the security alert is intentionally pinned to the former
  -- address. Employee receipts are not account-bound.
  return new;
end;
$$;

-- Email-only changes are now handled by lease-safe retargeting above. Keep the
-- older assignee trigger for role/deactivation changes, where assignment work
-- really must be recreated or escalated to directors.
drop trigger if exists users_enqueue_assignee_account_change_review
  on public.users;
create trigger users_enqueue_assignee_account_change_review
after update of role, is_active on public.users
for each row execute function public.enqueue_assignee_account_change_review();

-- Repair delivery rows already cancelled by migration 010 before this forward
-- fix was applied. Retarget first, validate against the authoritative workflow
-- state, and leave genuinely stale work cancelled.
update public.notification_outbox job
set recipient_email = lower(recipient.email),
  status = 'queued',
  attempts = least(job.attempts, job.max_attempts - 1),
  available_at = now(),
  claimed_at = null,
  claimed_by = null,
  lease_token = null,
  lease_expires_at = null,
  last_error = 'Retargeted after account email change; pending validation'
from public.users recipient
where job.recipient_user_id = recipient.id
  and job.status = 'cancelled'
  and job.last_error = 'Account email changed before delivery'
  and job.event_type in (
    'manager_review',
    'director_review',
    'director_submission_notice',
    'unassigned_request'
  )
  and not exists (
    select 1
    from public.notification_outbox replacement
    where replacement.id <> job.id
      and replacement.leave_request_id = job.leave_request_id
      and replacement.approval_cycle = job.approval_cycle
      and replacement.request_version = job.request_version
      and replacement.event_type = job.event_type
      and replacement.recipient_user_id = job.recipient_user_id
      and replacement.recipient_email = lower(recipient.email)
      and replacement.status in ('queued', 'processing', 'sent')
  );

update public.notification_outbox job
set status = 'cancelled',
  last_error = 'Notification or recipient changed before delivery'
where job.status = 'queued'
  and job.last_error = 'Retargeted after account email change; pending validation'
  and not public.notification_is_current(job);

update public.notification_outbox job
set last_error = null
where job.status = 'queued'
  and job.last_error = 'Retargeted after account email change; pending validation';

revoke all on function public.cancel_stale_account_notification_delivery()
  from public, anon, authenticated;
