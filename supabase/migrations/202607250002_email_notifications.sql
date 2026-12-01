-- Transactional email outbox for n8n delivery.
--
-- Decisions are deliberately not represented here: email links only open the
-- authenticated Requests workspace. The normal role, assignment, note, cycle,
-- and optimistic-version checks remain the only way to change a request.

create table public.notification_outbox (
  id uuid primary key default gen_random_uuid(),
  event_key text not null unique,
  event_type text not null check (
    event_type in ('manager_review', 'director_review', 'unassigned_request')
  ),
  leave_request_id text not null
    references public.leave_requests(id) on delete cascade,
  approval_cycle integer not null check (approval_cycle >= 1),
  request_version integer not null check (request_version >= 1),
  recipient_user_id text references public.users(id) on delete set null,
  recipient_email text not null,
  recipient_display_name text not null,
  status text not null default 'queued' check (
    status in ('queued', 'processing', 'sent', 'failed', 'cancelled')
  ),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 8 check (max_attempts between 1 and 25),
  available_at timestamptz not null default now(),
  claimed_at timestamptz,
  claimed_by text,
  lease_token uuid,
  lease_expires_at timestamptz,
  provider_message_id text,
  sent_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint notification_recipient_email_normalized check (
    recipient_email = lower(trim(recipient_email))
    and length(recipient_email) between 3 and 254
    and position('@' in recipient_email) > 1
  ),
  constraint notification_recipient_name_not_blank check (
    length(trim(recipient_display_name)) > 0
  ),
  constraint notification_event_key_not_blank check (
    length(trim(event_key)) > 0
  )
);

create index notification_outbox_claim_idx
  on public.notification_outbox (available_at, created_at)
  where status in ('queued', 'processing');
create index notification_outbox_request_idx
  on public.notification_outbox (leave_request_id, approval_cycle, created_at);
create index notification_outbox_recipient_idx
  on public.notification_outbox (recipient_user_id, created_at desc);

alter table public.notification_outbox enable row level security;
revoke all on public.notification_outbox from anon, authenticated;

create or replace function public.set_notification_outbox_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

create trigger notification_outbox_set_updated_at
before update on public.notification_outbox
for each row execute function public.set_notification_outbox_updated_at();

create or replace function public.enqueue_request_notification(
  p_event_key text,
  p_event_type text,
  p_request public.leave_requests,
  p_recipient public.users
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_recipient.id is null
    or p_recipient.is_active is not true
    or p_recipient.email is null
  then
    return;
  end if;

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
    p_event_key,
    p_event_type,
    p_request.id,
    p_request.approval_cycle,
    p_request.version,
    p_recipient.id,
    lower(trim(p_recipient.email)),
    p_recipient.display_name
  )
  on conflict (event_key) do nothing;
end;
$$;

create or replace function public.enqueue_initial_request_review()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  recipient public.users%rowtype;
begin
  if new.status <> 'pending' then
    return new;
  end if;

  if new.approval_mode = 'supervisor_then_director' then
    if new.assigned_manager_user_id is not null then
      select * into recipient
      from public.users
      where id = new.assigned_manager_user_id
        and role = 'manager'
        and is_active is true;

      if found then
        perform public.enqueue_request_notification(
          format('manager:%s:%s:%s', new.id, new.approval_cycle, recipient.id),
          'manager_review',
          new,
          recipient
        );
        return new;
      end if;
    end if;

    for recipient in
      select * from public.users
      where role = 'director' and is_active is true
      order by id
    loop
      perform public.enqueue_request_notification(
        format('unassigned:%s:%s:%s', new.id, new.approval_cycle, recipient.id),
        'unassigned_request',
        new,
        recipient
      );
    end loop;
    return new;
  end if;

  -- Direct mode remains supported. Notify the active account selected in the
  -- form; if it cannot be resolved, notify directors so the request is not lost.
  if new.supervisor_email is not null then
    select * into recipient
    from public.users
    where lower(email) = lower(trim(new.supervisor_email))
      and role in ('manager', 'director')
      and is_active is true
    order by case role when 'manager' then 0 else 1 end, id
    limit 1;
  end if;

  if recipient.id is not null then
    perform public.enqueue_request_notification(
      format('direct:%s:%s:%s', new.id, new.approval_cycle, recipient.id),
      'manager_review',
      new,
      recipient
    );
  else
    for recipient in
      select * from public.users
      where role = 'director' and is_active is true
      order by id
    loop
      perform public.enqueue_request_notification(
        format('direct:%s:%s:%s', new.id, new.approval_cycle, recipient.id),
        'manager_review',
        new,
        recipient
      );
    end loop;
  end if;

  return new;
end;
$$;

create trigger leave_requests_enqueue_initial_review
after insert on public.leave_requests
for each row execute function public.enqueue_initial_request_review();

create or replace function public.enqueue_followup_request_review()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  request_row public.leave_requests%rowtype;
  recipient public.users%rowtype;
begin
  select * into request_row
  from public.leave_requests
  where id = new.leave_request_id;

  if not found or request_row.status <> 'pending' then
    return new;
  end if;

  if new.action = 'approve' and new.stage = 'supervisor_review' then
    for recipient in
      select * from public.users
      where role = 'director' and is_active is true
      order by id
    loop
      perform public.enqueue_request_notification(
        format(
          'director:%s:%s:%s',
          request_row.id,
          request_row.approval_cycle,
          recipient.id
        ),
        'director_review',
        request_row,
        recipient
      );
    end loop;
    return new;
  end if;

  if new.action = 'assign' and new.target_user_id is not null then
    select * into recipient
    from public.users
    where id = new.target_user_id
      and role = 'manager'
      and is_active is true;

    if found then
      perform public.enqueue_request_notification(
        format('assignment:%s:%s', new.id, recipient.id),
        'manager_review',
        request_row,
        recipient
      );
    end if;
    return new;
  end if;

  if new.action = 'unassign' then
    for recipient in
      select * from public.users
      where role = 'director' and is_active is true
      order by id
    loop
      perform public.enqueue_request_notification(
        format('unassignment:%s:%s', new.id, recipient.id),
        'unassigned_request',
        request_row,
        recipient
      );
    end loop;
    return new;
  end if;

  if new.action = 'reopen' then
    -- A reopened request has a new approval cycle and must notify the first
    -- actor again. Reuse the same rules as a newly submitted request.
    if request_row.approval_mode = 'supervisor_then_director'
      and request_row.assigned_manager_user_id is not null
    then
      select * into recipient
      from public.users
      where id = request_row.assigned_manager_user_id
        and role = 'manager'
        and is_active is true;

      if found then
        perform public.enqueue_request_notification(
          format(
            'manager:%s:%s:%s',
            request_row.id,
            request_row.approval_cycle,
            recipient.id
          ),
          'manager_review',
          request_row,
          recipient
        );
        return new;
      end if;
    end if;

    if request_row.approval_mode = 'manager_one_step' then
      recipient := null;
      if request_row.supervisor_email is not null then
        select * into recipient
        from public.users
        where lower(email) = lower(trim(request_row.supervisor_email))
          and role in ('manager', 'director')
          and is_active is true
        order by case role when 'manager' then 0 else 1 end, id
        limit 1;
      end if;

      if recipient.id is not null then
        perform public.enqueue_request_notification(
          format(
            'reopen-direct:%s:%s:%s',
            request_row.id,
            request_row.approval_cycle,
            recipient.id
          ),
          'manager_review',
          request_row,
          recipient
        );
        return new;
      end if;
    end if;

    for recipient in
      select * from public.users
      where role = 'director' and is_active is true
      order by id
    loop
      perform public.enqueue_request_notification(
        format(
          'reopen:%s:%s:%s',
          request_row.id,
          request_row.approval_cycle,
          recipient.id
        ),
        case
          when request_row.approval_mode = 'supervisor_then_director'
            then 'unassigned_request'
          else 'manager_review'
        end,
        request_row,
        recipient
      );
    end loop;
  end if;

  return new;
end;
$$;

create trigger approval_actions_enqueue_followup_review
after insert on public.approval_actions
for each row execute function public.enqueue_followup_request_review();

create or replace function public.enqueue_assignee_account_change_review()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  request_row public.leave_requests%rowtype;
  director public.users%rowtype;
begin
  if old.email is not distinct from new.email
    and old.role is not distinct from new.role
    and old.is_active is not distinct from new.is_active
  then
    return new;
  end if;

  for request_row in
    select request.*
    from public.leave_requests request
    where request.status = 'pending'
      and request.approval_mode = 'supervisor_then_director'
      and request.assigned_manager_user_id = new.id
      and not exists (
        select 1 from public.approval_actions action
        where action.leave_request_id = request.id
          and action.approval_cycle = request.approval_cycle
          and action.stage = 'supervisor_review'
          and action.action = 'approve'
      )
  loop
    if new.role = 'manager' and new.is_active is true then
      perform public.enqueue_request_notification(
        format(
          'assignee-account:%s:%s:%s:%s',
          request_row.id,
          request_row.approval_cycle,
          new.id,
          md5(new.email || new.updated_at::text)
        ),
        'manager_review',
        request_row,
        new
      );
    else
      for director in
        select * from public.users
        where role = 'director' and is_active is true
        order by id
      loop
        perform public.enqueue_request_notification(
          format(
            'assignee-unavailable:%s:%s:%s:%s',
            request_row.id,
            request_row.approval_cycle,
            director.id,
            md5(new.role || new.is_active::text || new.updated_at::text)
          ),
          'unassigned_request',
          request_row,
          director
        );
      end loop;
    end if;
  end loop;

  return new;
end;
$$;

create trigger users_enqueue_assignee_account_change_review
after update of email, role, is_active on public.users
for each row execute function public.enqueue_assignee_account_change_review();

create or replace function public.notification_is_current(
  p_job public.notification_outbox
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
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

create or replace function public.claim_email_notification_jobs(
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

  -- Expired or superseded work is never delivered. This also revokes queued
  -- mail when an account is deactivated, reassigned, or its stage advances.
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

create or replace function public.ack_email_notification_job(
  p_id uuid,
  p_lease_token uuid,
  p_provider_message_id text default null
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  affected integer;
begin
  -- Keeping the lease token after delivery makes acknowledgement idempotent.
  if exists (
    select 1 from public.notification_outbox
    where id = p_id and lease_token = p_lease_token and status = 'sent'
  ) then
    return true;
  end if;

  update public.notification_outbox
  set status = 'sent',
    sent_at = now(),
    provider_message_id = nullif(trim(p_provider_message_id), ''),
    lease_expires_at = null,
    last_error = null
  where id = p_id
    and lease_token = p_lease_token
    and status = 'processing';

  get diagnostics affected = row_count;
  return affected = 1;
end;
$$;

revoke all on function public.enqueue_request_notification(
  text, text, public.leave_requests, public.users
) from public, anon, authenticated;
revoke all on function public.set_notification_outbox_updated_at()
  from public, anon, authenticated;
revoke all on function public.enqueue_initial_request_review()
  from public, anon, authenticated;
revoke all on function public.enqueue_followup_request_review()
  from public, anon, authenticated;
revoke all on function public.enqueue_assignee_account_change_review()
  from public, anon, authenticated;
revoke all on function public.notification_is_current(public.notification_outbox)
  from public, anon, authenticated;
revoke all on function public.claim_email_notification_jobs(integer, text, integer)
  from public, anon, authenticated;
revoke all on function public.ack_email_notification_job(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.claim_email_notification_jobs(integer, text, integer)
  to service_role;
grant execute on function public.ack_email_notification_job(uuid, uuid, text)
  to service_role;
