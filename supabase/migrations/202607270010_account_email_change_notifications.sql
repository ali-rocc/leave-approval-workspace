-- Deliver account-email verification and old-address security alerts through
-- the existing transactional, webhook-driven n8n outbox. Confirmation tokens
-- are never stored here. The application deterministically derives the
-- short-lived token from server-only key material only while rendering a
-- claimed verification message.

alter table public.notification_outbox
  alter column leave_request_id drop not null,
  alter column approval_cycle drop not null,
  alter column request_version drop not null;

alter table public.notification_outbox
  add column email_change_request_id uuid
    references public.auth_email_change_requests(id) on delete cascade;

alter table public.notification_outbox
  drop constraint if exists notification_outbox_event_type_check;

alter table public.notification_outbox
  add constraint notification_outbox_event_type_check check (
    event_type in (
      'manager_review',
      'director_review',
      'unassigned_request',
      'director_submission_notice',
      'employee_receipt',
      'account_email_verification',
      'account_email_changed_alert'
    )
  ),
  add constraint notification_outbox_subject_check check (
    (
      leave_request_id is not null
      and email_change_request_id is null
      and approval_cycle is not null
      and request_version is not null
      and event_type in (
        'manager_review',
        'director_review',
        'unassigned_request',
        'director_submission_notice',
        'employee_receipt'
      )
    )
    or
    (
      leave_request_id is null
      and email_change_request_id is not null
      and approval_cycle is null
      and request_version is null
      and event_type in (
        'account_email_verification',
        'account_email_changed_alert'
      )
    )
  );

create index notification_outbox_email_change_idx
  on public.notification_outbox (email_change_request_id, created_at);

create or replace function public.enqueue_auth_email_change_verification()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  recipient public.users%rowtype;
begin
  select * into recipient
  from public.users
  where id = new.user_id and is_active is true;

  if not found then
    return new;
  end if;

  insert into public.notification_outbox (
    event_key,
    event_type,
    email_change_request_id,
    recipient_user_id,
    recipient_email,
    recipient_display_name
  ) values (
    format('account-email-verification:%s', new.id),
    'account_email_verification',
    new.id,
    new.user_id,
    new.new_email,
    recipient.display_name
  )
  on conflict (event_key) do nothing;

  return new;
end;
$$;

create trigger auth_email_change_requests_enqueue_verification
after insert on public.auth_email_change_requests
for each row execute function public.enqueue_auth_email_change_verification();

create or replace function public.enqueue_auth_email_changed_alert()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  recipient public.users%rowtype;
begin
  if old.confirmed_at is not null or new.confirmed_at is null then
    return new;
  end if;

  select * into recipient from public.users where id = new.user_id;
  if not found then
    return new;
  end if;

  insert into public.notification_outbox (
    event_key,
    event_type,
    email_change_request_id,
    recipient_user_id,
    recipient_email,
    recipient_display_name
  ) values (
    format('account-email-changed-alert:%s', new.id),
    'account_email_changed_alert',
    new.id,
    new.user_id,
    new.old_email,
    recipient.display_name
  )
  on conflict (event_key) do nothing;

  return new;
end;
$$;

create trigger auth_email_change_requests_enqueue_changed_alert
after update of confirmed_at on public.auth_email_change_requests
for each row execute function public.enqueue_auth_email_changed_alert();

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

  -- The assignee-account trigger creates replacement approval messages for
  -- the new address. A worker that fetched a processing row before this
  -- transaction committed may still deliver it once (documented at-least-once
  -- race), but it can no longer acknowledge or reclaim that stale row.
  update public.notification_outbox
  set status = 'cancelled',
    lease_expires_at = null,
    last_error = 'Account email changed before delivery'
  where recipient_user_id = new.id
    and recipient_email = old.email
    and status in ('queued', 'processing')
    and event_type <> 'account_email_changed_alert';

  return new;
end;
$$;

create trigger users_cancel_stale_account_notification_delivery
after update of email on public.users
for each row execute function public.cancel_stale_account_notification_delivery();

create or replace function public.notification_is_current(
  p_job public.notification_outbox
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    (
      p_job.event_type = 'account_email_verification'
      and exists (
        select 1
        from public.auth_email_change_requests change_request
        join public.users recipient on recipient.id = change_request.user_id
        where change_request.id = p_job.email_change_request_id
          and change_request.confirmed_at is null
          and change_request.cancelled_at is null
          and change_request.expires_at > now()
          and recipient.is_active is true
          and lower(recipient.email) = change_request.old_email
          and p_job.recipient_user_id = recipient.id
          and p_job.recipient_email = change_request.new_email
          and not exists (
            select 1 from public.users conflicting_user
            where conflicting_user.id <> recipient.id
              and lower(conflicting_user.email) = change_request.new_email
          )
      )
    )
    or
    (
      p_job.event_type = 'account_email_changed_alert'
      and exists (
        select 1
        from public.auth_email_change_requests change_request
        join public.users recipient on recipient.id = change_request.user_id
        where change_request.id = p_job.email_change_request_id
          and change_request.confirmed_at is not null
          and lower(recipient.email) = change_request.new_email
          and p_job.recipient_user_id = recipient.id
          and p_job.recipient_email = change_request.old_email
      )
    )
    or
    (
      p_job.event_type = 'employee_receipt'
      and p_job.recipient_user_id is null
      and exists (
        select 1
        from public.leave_requests request
        where request.id = p_job.leave_request_id
          and lower(trim(request.employee_email))
            = lower(trim(p_job.recipient_email))
      )
    )
    or exists (
      select 1
      from public.leave_requests request
      join public.users recipient on recipient.id = p_job.recipient_user_id
      where request.id = p_job.leave_request_id
        and request.status = 'pending'
        and request.approval_cycle = p_job.approval_cycle
        and request.version = p_job.request_version
        and recipient.is_active is true
        and lower(recipient.email) = lower(p_job.recipient_email)
        and (
          (
            p_job.event_type = 'manager_review'
            and (
              (
                request.approval_mode = 'manager_one_step'
                and recipient.role in ('manager', 'director')
              )
              or (
                request.approval_mode = 'supervisor_then_director'
                and recipient.role = 'manager'
                and request.assigned_manager_user_id = recipient.id
                and not exists (
                  select 1 from public.approval_actions action
                  where action.leave_request_id = request.id
                    and action.approval_cycle = request.approval_cycle
                    and action.stage = 'supervisor_review'
                    and action.action = 'approve'
                )
              )
            )
          )
          or (
            p_job.event_type = 'director_submission_notice'
            and request.approval_mode = 'supervisor_then_director'
            and recipient.role = 'director'
            and exists (
              select 1 from public.users assigned
              where assigned.id = request.assigned_manager_user_id
                and assigned.role = 'manager'
                and assigned.is_active is true
            )
            and not exists (
              select 1 from public.approval_actions action
              where action.leave_request_id = request.id
                and action.approval_cycle = request.approval_cycle
                and action.stage = 'supervisor_review'
                and action.action = 'approve'
            )
          )
          or (
            p_job.event_type = 'director_review'
            and request.approval_mode = 'supervisor_then_director'
            and recipient.role = 'director'
            and exists (
              select 1 from public.approval_actions action
              where action.leave_request_id = request.id
                and action.approval_cycle = request.approval_cycle
                and action.stage = 'supervisor_review'
                and action.action = 'approve'
            )
          )
          or (
            p_job.event_type = 'unassigned_request'
            and request.approval_mode = 'supervisor_then_director'
            and not exists (
              select 1 from public.users assigned
              where assigned.id = request.assigned_manager_user_id
                and assigned.role = 'manager'
                and assigned.is_active is true
            )
            and recipient.role = 'director'
            and not exists (
              select 1 from public.approval_actions action
              where action.leave_request_id = request.id
                and action.approval_cycle = request.approval_cycle
                and action.stage = 'supervisor_review'
                and action.action = 'approve'
            )
          )
        )
    );
$$;

drop function public.claim_email_notification_jobs(integer, text, integer);

create function public.claim_email_notification_jobs(
  p_limit integer,
  p_worker_id text,
  p_lease_seconds integer default 300
)
returns table (
  id uuid,
  lease_token uuid,
  event_type text,
  recipient_email text,
  recipient_display_name text,
  leave_request_id text,
  approval_cycle integer,
  request_version integer,
  request_kind text,
  employee_name text,
  department_name text,
  leave_type_name text,
  start_date date,
  end_date date,
  email_change_request_id uuid,
  email_change_user_id text,
  email_change_new_email text
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_limit < 1 or p_limit > 25 then
    raise exception 'p_limit must be between 1 and 25';
  end if;
  if length(trim(p_worker_id)) < 1 or length(p_worker_id) > 100 then
    raise exception 'p_worker_id must be between 1 and 100 characters';
  end if;
  if p_lease_seconds < 30 or p_lease_seconds > 1800 then
    raise exception 'p_lease_seconds must be between 30 and 1800';
  end if;

  update public.notification_outbox job
  set status = case
      when job.attempts >= job.max_attempts then 'failed'
      else 'cancelled'
    end,
    last_error = case
      when job.attempts >= job.max_attempts then 'Maximum delivery attempts reached'
      else 'Notification or recipient changed before delivery'
    end,
    lease_expires_at = null
  where job.status in ('queued', 'processing')
    and (job.status = 'queued' or job.lease_expires_at <= now())
    and (
      job.attempts >= job.max_attempts
      or not public.notification_is_current(job)
    );

  return query
  with candidates as (
    select job.id
    from public.notification_outbox job
    where (
        job.status = 'queued'
        or (job.status = 'processing' and job.lease_expires_at <= now())
      )
      and job.available_at <= now()
      and job.attempts < job.max_attempts
      and public.notification_is_current(job)
    order by job.available_at, job.created_at, job.id
    for update skip locked
    limit p_limit
  ), claimed as (
    update public.notification_outbox job
    set status = 'processing',
      attempts = job.attempts + 1,
      claimed_at = now(),
      claimed_by = p_worker_id,
      lease_token = gen_random_uuid(),
      lease_expires_at = now() + make_interval(secs => p_lease_seconds),
      last_error = null
    from candidates
    where job.id = candidates.id
    returning job.*
  )
  select
    claimed.id,
    claimed.lease_token,
    claimed.event_type,
    claimed.recipient_email,
    claimed.recipient_display_name,
    claimed.leave_request_id,
    claimed.approval_cycle,
    claimed.request_version,
    request.request_kind,
    request.employee_name,
    department.name,
    leave_type.name,
    request.start_date,
    request.end_date,
    claimed.email_change_request_id,
    change_request.user_id,
    change_request.new_email
  from claimed
  left join public.leave_requests request
    on request.id = claimed.leave_request_id
  left join public.departments department
    on department.code = request.department_code
  left join public.leave_types leave_type
    on leave_type.code = request.leave_type_code
  left join public.auth_email_change_requests change_request
    on change_request.id = claimed.email_change_request_id
  order by claimed.available_at, claimed.created_at, claimed.id;
end;
$$;

revoke all on function public.enqueue_auth_email_change_verification()
  from public, anon, authenticated;
revoke all on function public.enqueue_auth_email_changed_alert()
  from public, anon, authenticated;
revoke all on function public.cancel_stale_account_notification_delivery()
  from public, anon, authenticated;
revoke all on function public.notification_is_current(public.notification_outbox)
  from public, anon, authenticated;
revoke all on function public.claim_email_notification_jobs(integer, text, integer)
  from public, anon, authenticated;
grant execute on function public.claim_email_notification_jobs(integer, text, integer)
  to service_role;
