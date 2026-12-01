-- Send one non-actionable acknowledgement to the employee when a leave or
-- excuse request is accepted. The outbox row is inserted by an AFTER INSERT
-- trigger, so it commits or rolls back with the request and the existing
-- manager/director notification jobs.

alter table public.notification_outbox
  drop constraint if exists notification_outbox_event_type_check;

alter table public.notification_outbox
  add constraint notification_outbox_event_type_check check (
    event_type in (
      'manager_review',
      'director_review',
      'unassigned_request',
      'director_submission_notice',
      'employee_receipt'
    )
  );

create or replace function public.enqueue_employee_submission_receipt()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.notification_outbox (
    event_key,
    event_type,
    leave_request_id,
    approval_cycle,
    request_version,
    recipient_user_id,
    recipient_email,
    recipient_display_name
  ) values (
    format('receipt:%s', new.id),
    'employee_receipt',
    new.id,
    new.approval_cycle,
    new.version,
    null,
    lower(trim(new.employee_email)),
    new.employee_name
  )
  on conflict (event_key) do nothing;

  return new;
end;
$$;

create trigger leave_requests_enqueue_employee_receipt
after insert on public.leave_requests
for each row execute function public.enqueue_employee_submission_receipt();

create or replace function public.notification_is_current(
  p_job public.notification_outbox
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  -- A receipt confirms the immutable submission event. It remains deliverable
  -- if approval status, workflow stage, cycle, or request version changes
  -- before the worker claims it. Deleting the request still cascades the job,
  -- and changing the destination email invalidates the queued copy.
  select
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

-- PostgreSQL cannot change the row type of an existing function with CREATE
-- OR REPLACE. Dropping and recreating inside this transactional migration makes
-- request_kind available to the renderer without exposing any private fields.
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
  end_date date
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

  -- Expired or superseded approval work is never delivered. Employee receipt
  -- jobs remain current across workflow transitions by design.
  update public.notification_outbox job
  set status = case
      when job.attempts >= job.max_attempts then 'failed'
      else 'cancelled'
    end,
    last_error = case
      when job.attempts >= job.max_attempts then 'Maximum delivery attempts reached'
      else 'Request stage or recipient changed before delivery'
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
        or (
          job.status = 'processing'
          and job.lease_expires_at <= now()
        )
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
      lease_expires_at = now()
        + make_interval(secs => p_lease_seconds),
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
    request.end_date
  from claimed
  join public.leave_requests request on request.id = claimed.leave_request_id
  join public.departments department on department.code = request.department_code
  join public.leave_types leave_type on leave_type.code = request.leave_type_code
  order by claimed.available_at, claimed.created_at, claimed.id;
end;
$$;

revoke all on function public.enqueue_employee_submission_receipt()
  from public, anon, authenticated;
revoke all on function public.notification_is_current(public.notification_outbox)
  from public, anon, authenticated;
revoke all on function public.claim_email_notification_jobs(integer, text, integer)
  from public, anon, authenticated;
grant execute on function public.claim_email_notification_jobs(integer, text, integer)
  to service_role;
