-- Notify the applicant after a final approval, rejection, or cancellation.
-- The immutable approval action supplies both the idempotency identity and the
-- applicant-facing decision reason. Jobs are committed or rolled back in the
-- same transaction as the request status, annual-leave accounting, and audit.

alter table public.notification_outbox
  add column approval_action_id bigint
    references public.approval_actions(id) on delete cascade;

create index notification_outbox_approval_action_idx
  on public.notification_outbox (approval_action_id, created_at);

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
      'employee_approved',
      'employee_rejected',
      'employee_cancelled',
      'account_email_verification',
      'account_email_changed_alert'
    )
  );

alter table public.notification_outbox
  drop constraint if exists notification_outbox_subject_check;

alter table public.notification_outbox
  add constraint notification_outbox_subject_check check (
    (
      leave_request_id is not null
      and email_change_request_id is null
      and approval_action_id is null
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
      leave_request_id is not null
      and email_change_request_id is null
      and approval_action_id is not null
      and approval_cycle is not null
      and request_version is not null
      and event_type in (
        'employee_approved',
        'employee_rejected',
        'employee_cancelled'
      )
    )
    or
    (
      leave_request_id is null
      and email_change_request_id is not null
      and approval_action_id is null
      and approval_cycle is null
      and request_version is null
      and event_type in (
        'account_email_verification',
        'account_email_changed_alert'
      )
    )
  );

create or replace function public.enqueue_employee_decision_notification()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  request public.leave_requests%rowtype;
  decision_event_type text;
begin
  select * into request
  from public.leave_requests
  where id = new.leave_request_id;

  if not found then
    return new;
  end if;

  if new.action in ('approve', 'override_approve')
    and request.status = 'approved'
  then
    decision_event_type := 'employee_approved';
  elsif new.action in ('reject', 'override_reject')
    and request.status = 'rejected'
  then
    decision_event_type := 'employee_rejected';
  elsif new.action = 'cancel' and request.status = 'cancelled' then
    decision_event_type := 'employee_cancelled';
  else
    -- This includes supervisor approval while final director review is still
    -- pending, assignment actions, reopening, and malformed action/status
    -- combinations. None represents a final applicant outcome.
    return new;
  end if;

  insert into public.notification_outbox (
    event_key,
    event_type,
    leave_request_id,
    approval_cycle,
    request_version,
    approval_action_id,
    recipient_user_id,
    recipient_email,
    recipient_display_name
  ) values (
    format('employee-decision:%s', new.id),
    decision_event_type,
    request.id,
    request.approval_cycle,
    request.version,
    new.id,
    null,
    lower(trim(request.employee_email)),
    request.employee_name
  )
  on conflict (event_key) do nothing;

  return new;
end;
$$;

create trigger approval_actions_enqueue_employee_decision
after insert on public.approval_actions
for each row execute function public.enqueue_employee_decision_notification();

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
    or
    (
      p_job.event_type in (
        'employee_approved',
        'employee_rejected',
        'employee_cancelled'
      )
      and p_job.recipient_user_id is null
      and exists (
        select 1
        from public.leave_requests request
        join public.approval_actions action
          on action.id = p_job.approval_action_id
        where request.id = p_job.leave_request_id
          and action.leave_request_id = request.id
          and action.approval_cycle = p_job.approval_cycle
          and lower(trim(request.employee_email))
            = lower(trim(p_job.recipient_email))
          and (
            (
              p_job.event_type = 'employee_approved'
              and request.status = 'approved'
              and action.action in ('approve', 'override_approve')
            )
            or
            (
              p_job.event_type = 'employee_rejected'
              and request.status = 'rejected'
              and action.action in ('reject', 'override_reject')
            )
            or
            (
              p_job.event_type = 'employee_cancelled'
              and request.status = 'cancelled'
              and action.action = 'cancel'
            )
          )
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

-- PostgreSQL cannot change a function's table-return shape with CREATE OR
-- REPLACE. Recreate it transactionally and expose only the decision note, not
-- the employee's original request reason or supporting document.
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
  decision_reason text,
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
    decision_action.note,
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
  left join public.approval_actions decision_action
    on decision_action.id = claimed.approval_action_id
  left join public.auth_email_change_requests change_request
    on change_request.id = claimed.email_change_request_id
  order by claimed.available_at, claimed.created_at, claimed.id;
end;
$$;

revoke all on function public.enqueue_employee_decision_notification()
  from public, anon, authenticated;
revoke all on function public.notification_is_current(public.notification_outbox)
  from public, anon, authenticated;
revoke all on function public.claim_email_notification_jobs(integer, text, integer)
  from public, anon, authenticated;
grant execute on function public.claim_email_notification_jobs(integer, text, integer)
  to service_role;
