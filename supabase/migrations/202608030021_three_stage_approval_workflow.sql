-- Fixed three-stage review: Direct Supervisor -> HR Manager -> Medical
-- Director. The existing `manager` storage role and assignment columns remain
-- the backwards-compatible representation of a direct supervisor.

alter table public.users
  drop constraint if exists users_role;

alter table public.users
  add constraint users_role check (
    role in ('viewer', 'manager', 'hr_manager', 'director')
  );

alter table public.approval_actions
  drop constraint if exists approval_actions_stage;

alter table public.approval_actions
  add constraint approval_actions_stage check (
    stage in (
      'manager_decision',
      'supervisor_review',
      'hr_review',
      'director_review'
    )
  ),
  add column coverage_confirmed boolean,
  add column balance_verified boolean,
  add constraint approval_actions_coverage_stage check (
    coverage_confirmed is null or stage = 'supervisor_review'
  ),
  add constraint approval_actions_balance_stage check (
    balance_verified is null or stage = 'hr_review'
  );

-- Old immutable actions deliberately retain NULL verification values. Require
-- explicit confirmation only for normal approvals inserted after migration.
create function public.validate_three_stage_approval_action()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor_role text;
  actor_active boolean;
begin
  select role, is_active into actor_role, actor_active
  from public.users
  where id = new.actor_user_id;

  if new.stage in ('supervisor_review', 'hr_review')
    and new.action in ('override_approve', 'override_reject')
  then
    raise exception using
      errcode = '23514',
      constraint = 'approval_actions_strict_stage_sequence',
      message = 'Supervisor and HR review stages cannot be bypassed';
  end if;

  if new.stage = 'supervisor_review'
    and new.action in ('approve', 'reject')
    and (actor_role <> 'manager' or actor_active is not true)
  then
    raise exception using
      errcode = '23514',
      constraint = 'approval_actions_supervisor_actor_required',
      message = 'An active direct supervisor must decide the supervisor stage';
  end if;

  if new.stage = 'hr_review'
    and new.action in ('approve', 'reject')
    and (actor_role <> 'hr_manager' or actor_active is not true)
  then
    raise exception using
      errcode = '23514',
      constraint = 'approval_actions_hr_actor_required',
      message = 'An active HR manager must decide the HR stage';
  end if;

  if new.stage = 'director_review'
    and new.action in ('approve', 'reject')
    and (actor_role <> 'director' or actor_active is not true)
  then
    raise exception using
      errcode = '23514',
      constraint = 'approval_actions_director_actor_required',
      message = 'An active medical director must decide the director stage';
  end if;

  if new.stage = 'supervisor_review'
    and new.action = 'approve'
    and new.coverage_confirmed is not true
  then
    raise exception using
      errcode = '23514',
      constraint = 'approval_actions_supervisor_coverage_required',
      message = 'Supervisor approval requires confirmed departmental coverage';
  end if;

  if new.stage = 'hr_review'
    and new.action = 'approve'
    and new.balance_verified is not true
  then
    raise exception using
      errcode = '23514',
      constraint = 'approval_actions_hr_balance_required',
      message = 'HR approval requires verified annual-leave or excuse availability';
  end if;

  return new;
end;
$$;

create trigger approval_actions_validate_three_stage
before insert on public.approval_actions
for each row execute function public.validate_three_stage_approval_action();

-- Extend the latest outbox constraints while preserving request, applicant,
-- account-security, and birthday notification subjects.
alter table public.notification_outbox
  drop constraint if exists notification_outbox_event_type_check;

alter table public.notification_outbox
  add constraint notification_outbox_event_type_check check (
    event_type in (
      'manager_review',
      'hr_review',
      'director_review',
      'unassigned_request',
      'unassigned_hr_review',
      'director_submission_notice',
      'employee_receipt',
      'employee_approved',
      'employee_rejected',
      'employee_cancelled',
      'employee_birthday',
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
      and birthday_employee_id is null
      and birthday_year is null
      and approval_cycle is not null
      and request_version is not null
      and event_type in (
        'manager_review',
        'hr_review',
        'director_review',
        'unassigned_request',
        'unassigned_hr_review',
        'director_submission_notice',
        'employee_receipt'
      )
    )
    or
    (
      leave_request_id is not null
      and email_change_request_id is null
      and approval_action_id is not null
      and birthday_employee_id is null
      and birthday_year is null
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
      and birthday_employee_id is null
      and birthday_year is null
      and approval_cycle is null
      and request_version is null
      and event_type in (
        'account_email_verification',
        'account_email_changed_alert'
      )
    )
    or
    (
      leave_request_id is null
      and email_change_request_id is null
      and approval_action_id is null
      and birthday_employee_id is not null
      and birthday_year is not null
      and approval_cycle is null
      and request_version is null
      and event_type = 'employee_birthday'
    )
  );

-- New requests always start with their resolved direct supervisor. Directors
-- still receive the existing informational submission notice; it is not an
-- actionable final-review message.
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
          'manager_review', new, recipient
        );

        for recipient in
          select * from public.users
          where role = 'director' and is_active is true
          order by id
        loop
          perform public.enqueue_request_notification(
            format(
              'director-submission:%s:%s:%s',
              new.id,
              new.approval_cycle,
              recipient.id
            ),
            'director_submission_notice', new, recipient
          );
        end loop;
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
        'unassigned_request', new, recipient
      );
    end loop;
    return new;
  end if;

  -- Legacy direct-mode compatibility for historical/manual inserts. The
  -- singleton workflow preference is locked to the staged mode below.
  if new.assigned_manager_user_id is not null then
    select * into recipient
    from public.users
    where id = new.assigned_manager_user_id
      and role = 'manager'
      and is_active is true;
    if found then
      perform public.enqueue_request_notification(
        format(
          'direct-primary:%s:%s:%s',
          new.id,
          new.approval_cycle,
          recipient.id
        ),
        'manager_review', new, recipient
      );
    end if;
  end if;

  for recipient in
    select * from public.users
    where role = 'director' and is_active is true
    order by id
  loop
    perform public.enqueue_request_notification(
      format(
        'direct-director:%s:%s:%s',
        new.id,
        new.approval_cycle,
        recipient.id
      ),
      'manager_review', new, recipient
    );
  end loop;
  return new;
end;
$$;

create or replace function public.enqueue_date_change_review()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  request_row public.leave_requests%rowtype;
  recipient public.users%rowtype;
  primary_manager_found boolean := false;
begin
  select * into request_row
  from public.leave_requests
  where id = new.leave_request_id;

  if not found or request_row.status <> 'pending' then
    return new;
  end if;

  if request_row.assigned_manager_user_id is not null then
    select * into recipient
    from public.users
    where id = request_row.assigned_manager_user_id
      and role = 'manager'
      and is_active is true;
    if found then
      primary_manager_found := true;
      perform public.enqueue_request_notification(
        format('date-change-manager:%s:%s', new.id, recipient.id),
        'manager_review', request_row, recipient
      );
    end if;
  end if;

  if request_row.approval_mode = 'supervisor_then_director'
    and primary_manager_found
  then
    for recipient in
      select * from public.users
      where role = 'director' and is_active is true
      order by id
    loop
      perform public.enqueue_request_notification(
        format('date-change-submission:%s:%s', new.id, recipient.id),
        'director_submission_notice', request_row, recipient
      );
    end loop;
  elsif request_row.approval_mode = 'supervisor_then_director' then
    for recipient in
      select * from public.users
      where role = 'director' and is_active is true
      order by id
    loop
      perform public.enqueue_request_notification(
        format('date-change-unassigned:%s:%s', new.id, recipient.id),
        'unassigned_request', request_row, recipient
      );
    end loop;
  else
    for recipient in
      select * from public.users
      where role = 'director' and is_active is true
      order by id
    loop
      perform public.enqueue_request_notification(
        format('date-change-director:%s:%s', new.id, recipient.id),
        'manager_review', request_row, recipient
      );
    end loop;
  end if;
  return new;
end;
$$;

-- Each successful stage queues only the next role. Historical override rows
-- remain valid, but the insert validator above prevents new staged cycles from
-- bypassing either the direct supervisor or HR manager.
create or replace function public.enqueue_followup_request_review()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  request_row public.leave_requests%rowtype;
  recipient public.users%rowtype;
  primary_manager_found boolean := false;
  hr_found boolean := false;
begin
  select * into request_row
  from public.leave_requests
  where id = new.leave_request_id;

  if not found
    or request_row.status <> 'pending'
    or new.approval_cycle <> request_row.approval_cycle
  then
    return new;
  end if;

  if new.action in ('approve', 'override_approve')
    and new.stage = 'supervisor_review'
  then
    for recipient in
      select * from public.users
      where role = 'hr_manager' and is_active is true
      order by id
    loop
      hr_found := true;
      perform public.enqueue_request_notification(
        format(
          'hr:%s:%s:%s',
          request_row.id,
          request_row.approval_cycle,
          recipient.id
        ),
        'hr_review', request_row, recipient
      );
    end loop;

    if not hr_found then
      for recipient in
        select * from public.users
        where role = 'director' and is_active is true
        order by id
      loop
        perform public.enqueue_request_notification(
          format(
            'unassigned-hr:%s:%s:%s',
            request_row.id,
            request_row.approval_cycle,
            recipient.id
          ),
          'unassigned_hr_review', request_row, recipient
        );
      end loop;
    end if;
    return new;
  end if;

  if new.action in ('approve', 'override_approve')
    and new.stage = 'hr_review'
  then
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
        'director_review', request_row, recipient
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
        'manager_review', request_row, recipient
      );
    end if;

    for recipient in
      select * from public.users
      where role = 'director' and is_active is true
      order by id
    loop
      perform public.enqueue_request_notification(
        format('assignment-director:%s:%s', new.id, recipient.id),
        case when request_row.approval_mode = 'supervisor_then_director'
          then 'director_submission_notice' else 'manager_review' end,
        request_row, recipient
      );
    end loop;
    return new;
  end if;

  if new.action = 'unassign' then
    if request_row.approval_mode = 'manager_one_step' then
      for recipient in
        select * from public.users
        where role = 'director' and is_active is true
        order by id
      loop
        perform public.enqueue_request_notification(
          format('unassignment-direct:%s:%s', new.id, recipient.id),
          'manager_review', request_row, recipient
        );
      end loop;
    else
      for recipient in
        select * from public.users
        where role = 'director' and is_active is true
        order by id
      loop
        perform public.enqueue_request_notification(
          format('unassignment:%s:%s', new.id, recipient.id),
          'unassigned_request', request_row, recipient
        );
      end loop;
    end if;
    return new;
  end if;

  if new.action <> 'reopen' then
    return new;
  end if;

  if request_row.assigned_manager_user_id is not null then
    select * into recipient
    from public.users
    where id = request_row.assigned_manager_user_id
      and role = 'manager'
      and is_active is true;
    if found then
      primary_manager_found := true;
      perform public.enqueue_request_notification(
        format(
          'reopen-manager:%s:%s:%s',
          request_row.id,
          request_row.approval_cycle,
          recipient.id
        ),
        'manager_review', request_row, recipient
      );
    end if;
  end if;

  if request_row.approval_mode = 'manager_one_step' then
    for recipient in
      select * from public.users
      where role = 'director' and is_active is true
      order by id
    loop
      perform public.enqueue_request_notification(
        format(
          'reopen-director:%s:%s:%s',
          request_row.id,
          request_row.approval_cycle,
          recipient.id
        ),
        'manager_review', request_row, recipient
      );
    end loop;
  elsif primary_manager_found then
    for recipient in
      select * from public.users
      where role = 'director' and is_active is true
      order by id
    loop
      perform public.enqueue_request_notification(
        format(
          'reopen-submission:%s:%s:%s',
          request_row.id,
          request_row.approval_cycle,
          recipient.id
        ),
        'director_submission_notice', request_row, recipient
      );
    end loop;
  else
    for recipient in
      select * from public.users
      where role = 'director' and is_active is true
      order by id
    loop
      perform public.enqueue_request_notification(
        format(
          'reopen-unassigned:%s:%s:%s',
          request_row.id,
          request_row.approval_cycle,
          recipient.id
        ),
        'unassigned_request', request_row, recipient
      );
    end loop;
  end if;
  return new;
end;
$$;

-- Account changes invalidate old recipients through currentness. Also queue
-- waiting HR work for a newly activated HR manager, or escalate when the last
-- active HR manager becomes unavailable.
create or replace function public.enqueue_assignee_account_change_review()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  request_row public.leave_requests%rowtype;
  recipient public.users%rowtype;
  hr_found boolean;
begin
  if tg_op = 'INSERT' then
    if new.role = 'hr_manager' and new.is_active is true then
      for request_row in
        select request.*
        from public.leave_requests request
        where request.status = 'pending'
          and request.approval_mode = 'supervisor_then_director'
          and exists (
            select 1 from public.approval_actions action
            where action.leave_request_id = request.id
              and action.approval_cycle = request.approval_cycle
              and action.stage = 'supervisor_review'
              and action.action in ('approve', 'override_approve')
          )
          and not exists (
            select 1 from public.approval_actions action
            where action.leave_request_id = request.id
              and action.approval_cycle = request.approval_cycle
              and action.stage = 'hr_review'
              and action.action in ('approve', 'override_approve')
          )
      loop
        perform public.enqueue_request_notification(
          format(
            'new-hr-account:%s:%s:%s:%s',
            request_row.id,
            request_row.approval_cycle,
            new.id,
            md5(new.created_at::text)
          ),
          'hr_review', request_row, new
        );
      end loop;
    end if;
    return new;
  end if;

  if old.role is not distinct from new.role
    and old.is_active is not distinct from new.is_active
  then
    return new;
  end if;

  -- Existing direct-supervisor assignment coverage.
  for request_row in
    select request.*
    from public.leave_requests request
    where request.status = 'pending'
      and request.assigned_manager_user_id = new.id
      and not exists (
        select 1 from public.approval_actions action
        where action.leave_request_id = request.id
          and action.approval_cycle = request.approval_cycle
          and action.stage = 'supervisor_review'
          and action.action in ('approve', 'override_approve')
      )
  loop
    if new.role = 'manager' and new.is_active is true then
      perform public.enqueue_request_notification(
        format(
          'assignee-account:%s:%s:%s:%s',
          request_row.id,
          request_row.approval_cycle,
          new.id,
          md5(new.role || new.is_active::text || new.updated_at::text)
        ),
        'manager_review', request_row, new
      );
    elsif request_row.approval_mode = 'manager_one_step' then
      for recipient in
        select * from public.users
        where role = 'director' and is_active is true
        order by id
      loop
        perform public.enqueue_request_notification(
          format(
            'assignee-cover:%s:%s:%s:%s',
            request_row.id,
            request_row.approval_cycle,
            recipient.id,
            md5(new.role || new.is_active::text || new.updated_at::text)
          ),
          'manager_review', request_row, recipient
        );
      end loop;
    else
      for recipient in
        select * from public.users
        where role = 'director' and is_active is true
        order by id
      loop
        perform public.enqueue_request_notification(
          format(
            'assignee-unavailable:%s:%s:%s:%s',
            request_row.id,
            request_row.approval_cycle,
            recipient.id,
            md5(new.role || new.is_active::text || new.updated_at::text)
          ),
          'unassigned_request', request_row, recipient
        );
      end loop;
    end if;
  end loop;

  if new.role = 'hr_manager' and new.is_active is true then
    for request_row in
      select request.*
      from public.leave_requests request
      where request.status = 'pending'
        and request.approval_mode = 'supervisor_then_director'
        and exists (
          select 1 from public.approval_actions action
          where action.leave_request_id = request.id
            and action.approval_cycle = request.approval_cycle
            and action.stage = 'supervisor_review'
            and action.action in ('approve', 'override_approve')
        )
        and not exists (
          select 1 from public.approval_actions action
          where action.leave_request_id = request.id
            and action.approval_cycle = request.approval_cycle
            and action.stage = 'hr_review'
            and action.action in ('approve', 'override_approve')
        )
    loop
      perform public.enqueue_request_notification(
        format(
          'hr-account:%s:%s:%s:%s',
          request_row.id,
          request_row.approval_cycle,
          new.id,
          md5(new.role || new.is_active::text || new.updated_at::text)
        ),
        'hr_review', request_row, new
      );
    end loop;
  elsif old.role = 'hr_manager' and old.is_active is true then
    for request_row in
      select request.*
      from public.leave_requests request
      where request.status = 'pending'
        and request.approval_mode = 'supervisor_then_director'
        and exists (
          select 1 from public.approval_actions action
          where action.leave_request_id = request.id
            and action.approval_cycle = request.approval_cycle
            and action.stage = 'supervisor_review'
            and action.action in ('approve', 'override_approve')
        )
        and not exists (
          select 1 from public.approval_actions action
          where action.leave_request_id = request.id
            and action.approval_cycle = request.approval_cycle
            and action.stage = 'hr_review'
            and action.action in ('approve', 'override_approve')
        )
    loop
      hr_found := false;
      for recipient in
        select * from public.users
        where role = 'hr_manager' and is_active is true
        order by id
      loop
        hr_found := true;
        perform public.enqueue_request_notification(
          format(
            'hr-account-cover:%s:%s:%s:%s',
            request_row.id,
            request_row.approval_cycle,
            recipient.id,
            md5(new.role || new.is_active::text || new.updated_at::text)
          ),
          'hr_review', request_row, recipient
        );
      end loop;

      if not hr_found then
        for recipient in
          select * from public.users
          where role = 'director' and is_active is true
          order by id
        loop
          perform public.enqueue_request_notification(
            format(
              'hr-account-unavailable:%s:%s:%s:%s',
              request_row.id,
              request_row.approval_cycle,
              recipient.id,
              md5(new.role || new.is_active::text || new.updated_at::text)
            ),
            'unassigned_hr_review', request_row, recipient
          );
        end loop;
      end if;
    end loop;
  end if;

  return new;
end;
$$;

drop trigger if exists users_enqueue_assignee_account_change_review
  on public.users;

create trigger users_enqueue_assignee_account_change_review
after update of role, is_active on public.users
for each row execute function public.enqueue_assignee_account_change_review();

drop trigger if exists users_enqueue_new_reviewer_requests
  on public.users;

create trigger users_enqueue_new_reviewer_requests
after insert on public.users
for each row execute function public.enqueue_assignee_account_change_review();

-- Migration 019 wrapped the request/account currentness function with birthday
-- handling. Replace the wrapped function, not `notification_is_current`, so
-- employee birthday delivery remains intact.
create or replace function public.notification_is_current_without_birthdays(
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
            or (
              p_job.event_type = 'employee_rejected'
              and request.status = 'rejected'
              and action.action in ('reject', 'override_reject')
            )
            or (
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
                    and action.action in ('approve', 'override_approve')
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
                and action.action in ('approve', 'override_approve')
            )
          )
          or (
            p_job.event_type = 'hr_review'
            and request.approval_mode = 'supervisor_then_director'
            and recipient.role = 'hr_manager'
            and exists (
              select 1 from public.approval_actions action
              where action.leave_request_id = request.id
                and action.approval_cycle = request.approval_cycle
                and action.stage = 'supervisor_review'
                and action.action in ('approve', 'override_approve')
            )
            and not exists (
              select 1 from public.approval_actions action
              where action.leave_request_id = request.id
                and action.approval_cycle = request.approval_cycle
                and action.stage = 'hr_review'
                and action.action in ('approve', 'override_approve')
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
                and action.action in ('approve', 'override_approve')
            )
            and exists (
              select 1 from public.approval_actions action
              where action.leave_request_id = request.id
                and action.approval_cycle = request.approval_cycle
                and action.stage = 'hr_review'
                and action.action in ('approve', 'override_approve')
            )
          )
          or (
            p_job.event_type = 'unassigned_request'
            and request.approval_mode = 'supervisor_then_director'
            and recipient.role = 'director'
            and not exists (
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
                and action.action in ('approve', 'override_approve')
            )
          )
          or (
            p_job.event_type = 'unassigned_hr_review'
            and request.approval_mode = 'supervisor_then_director'
            and recipient.role = 'director'
            and exists (
              select 1 from public.approval_actions action
              where action.leave_request_id = request.id
                and action.approval_cycle = request.approval_cycle
                and action.stage = 'supervisor_review'
                and action.action in ('approve', 'override_approve')
            )
            and not exists (
              select 1 from public.approval_actions action
              where action.leave_request_id = request.id
                and action.approval_cycle = request.approval_cycle
                and action.stage = 'hr_review'
                and action.action in ('approve', 'override_approve')
            )
            and not exists (
              select 1 from public.users hr
              where hr.role = 'hr_manager' and hr.is_active is true
            )
          )
        )
    );
$$;

-- Change all in-progress work to the fixed staged workflow and invalidate any
-- stale browser action payload. Completed rows keep their historical mode.
update public.workflow_preferences
set approval_mode = 'supervisor_then_director',
  updated_by_user_id = null,
  updated_at = now()
where id = 1;

update public.leave_requests
set approval_mode = 'supervisor_then_director',
  version = version + 1,
  updated_at = now()
where status = 'pending';

create function public.enforce_three_stage_workflow_preference()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.approval_mode <> 'supervisor_then_director' then
    raise exception using
      errcode = '23514',
      constraint = 'workflow_preferences_three_stage_required',
      message = 'The three-stage approval workflow is required';
  end if;
  return new;
end;
$$;

create trigger workflow_preferences_require_three_stage_insert
before insert on public.workflow_preferences
for each row execute function public.enforce_three_stage_workflow_preference();

create trigger workflow_preferences_require_three_stage_update
before update of approval_mode on public.workflow_preferences
for each row execute function public.enforce_three_stage_workflow_preference();

create function public.enforce_three_stage_request_cycle()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.approval_mode := 'supervisor_then_director';
  elsif new.status = 'pending'
    and (
      old.status <> 'pending'
      or new.approval_cycle <> old.approval_cycle
    )
  then
    new.approval_mode := 'supervisor_then_director';
  end if;
  return new;
end;
$$;

create trigger leave_requests_force_three_stage_insert
before insert on public.leave_requests
for each row execute function public.enforce_three_stage_request_cycle();

create trigger leave_requests_force_three_stage_new_cycle
before update of status, approval_cycle on public.leave_requests
for each row execute function public.enforce_three_stage_request_cycle();

-- Requeue the authoritative current stage with migration-specific event keys.
-- Existing jobs carry the old request version and are intentionally allowed to
-- become stale; immutable delivery history remains available for audit.
do $$
declare
  request_row public.leave_requests%rowtype;
  recipient public.users%rowtype;
  reviewer_found boolean;
begin
  for request_row in
    select * from public.leave_requests
    where status = 'pending'
    order by submitted_at, id
  loop
    if not exists (
      select 1 from public.approval_actions action
      where action.leave_request_id = request_row.id
        and action.approval_cycle = request_row.approval_cycle
        and action.stage = 'supervisor_review'
        and action.action in ('approve', 'override_approve')
    ) then
      reviewer_found := false;
      for recipient in
        select * from public.users
        where id = request_row.assigned_manager_user_id
          and role = 'manager'
          and is_active is true
      loop
        reviewer_found := true;
        perform public.enqueue_request_notification(
          format(
            'workflow-021:manager:%s:%s:%s:%s',
            request_row.id,
            request_row.approval_cycle,
            request_row.version,
            recipient.id
          ),
          'manager_review', request_row, recipient
        );
      end loop;

      if not reviewer_found then
        for recipient in
          select * from public.users
          where role = 'director' and is_active is true
          order by id
        loop
          perform public.enqueue_request_notification(
            format(
              'workflow-021:unassigned:%s:%s:%s:%s',
              request_row.id,
              request_row.approval_cycle,
              request_row.version,
              recipient.id
            ),
            'unassigned_request', request_row, recipient
          );
        end loop;
      end if;
    elsif not exists (
      select 1 from public.approval_actions action
      where action.leave_request_id = request_row.id
        and action.approval_cycle = request_row.approval_cycle
        and action.stage = 'hr_review'
        and action.action in ('approve', 'override_approve')
    ) then
      reviewer_found := false;
      for recipient in
        select * from public.users
        where role = 'hr_manager' and is_active is true
        order by id
      loop
        reviewer_found := true;
        perform public.enqueue_request_notification(
          format(
            'workflow-021:hr:%s:%s:%s:%s',
            request_row.id,
            request_row.approval_cycle,
            request_row.version,
            recipient.id
          ),
          'hr_review', request_row, recipient
        );
      end loop;

      if not reviewer_found then
        for recipient in
          select * from public.users
          where role = 'director' and is_active is true
          order by id
        loop
          perform public.enqueue_request_notification(
            format(
              'workflow-021:unassigned-hr:%s:%s:%s:%s',
              request_row.id,
              request_row.approval_cycle,
              request_row.version,
              recipient.id
            ),
            'unassigned_hr_review', request_row, recipient
          );
        end loop;
      end if;
    else
      for recipient in
        select * from public.users
        where role = 'director' and is_active is true
        order by id
      loop
        perform public.enqueue_request_notification(
          format(
            'workflow-021:director:%s:%s:%s:%s',
            request_row.id,
            request_row.approval_cycle,
            request_row.version,
            recipient.id
          ),
          'director_review', request_row, recipient
        );
      end loop;
    end if;
  end loop;
end;
$$;

revoke all on function public.validate_three_stage_approval_action()
  from public, anon, authenticated;
revoke all on function public.enqueue_initial_request_review()
  from public, anon, authenticated;
revoke all on function public.enqueue_date_change_review()
  from public, anon, authenticated;
revoke all on function public.enqueue_followup_request_review()
  from public, anon, authenticated;
revoke all on function public.enqueue_assignee_account_change_review()
  from public, anon, authenticated;
revoke all on function public.notification_is_current_without_birthdays(
  public.notification_outbox
) from public, anon, authenticated;
revoke all on function public.enforce_three_stage_workflow_preference()
  from public, anon, authenticated;
revoke all on function public.enforce_three_stage_request_cycle()
  from public, anon, authenticated;
