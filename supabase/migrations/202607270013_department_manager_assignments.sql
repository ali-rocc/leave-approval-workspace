-- Director-managed department routing. The selected supervisor from a form
-- remains the first choice; this table supplies a reliable fallback when that
-- email is absent or is not linked to an active manager account.

create table public.department_manager_assignments (
  department_code text primary key
    references public.departments(code) on delete cascade,
  manager_user_id text references public.users(id) on delete restrict,
  version integer not null default 1 check (version >= 1),
  updated_by_user_id text references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

insert into public.department_manager_assignments (department_code)
select code from public.departments
on conflict (department_code) do nothing;

create index department_manager_assignments_manager_idx
  on public.department_manager_assignments(manager_user_id);

create table public.department_manager_assignment_events (
  id uuid primary key default gen_random_uuid(),
  department_code text not null
    references public.departments(code) on delete cascade,
  previous_manager_user_id text references public.users(id) on delete set null,
  new_manager_user_id text references public.users(id) on delete set null,
  actor_user_id text references public.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index department_manager_assignment_events_department_idx
  on public.department_manager_assignment_events(department_code, created_at desc);

create or replace function public.create_department_manager_assignment()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.department_manager_assignments (department_code)
  values (new.code)
  on conflict (department_code) do nothing;
  return new;
end;
$$;

create trigger departments_create_manager_assignment
after insert on public.departments
for each row execute function public.create_department_manager_assignment();

create or replace function public.validate_department_manager_assignment()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.manager_user_id is not null and not exists (
    select 1 from public.users
    where id = new.manager_user_id
      and role = 'manager'
      and is_active is true
  ) then
    raise exception using
      errcode = '23514',
      constraint = 'department_manager_assignments_active_manager',
      message = 'Department manager must be an active manager account';
  end if;
  return new;
end;
$$;

create trigger department_manager_assignments_validate
before insert or update of manager_user_id
on public.department_manager_assignments
for each row execute function public.validate_department_manager_assignment();

create trigger department_manager_assignments_set_updated_at
before update on public.department_manager_assignments
for each row execute function public.set_updated_at();

create trigger department_manager_assignment_events_immutable
before update or delete on public.department_manager_assignment_events
for each row execute function public.prevent_immutable_change();

create or replace function public.protect_assigned_department_manager()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  assigned_departments text;
begin
  if new.role = 'manager' and new.is_active is true then
    return new;
  end if;

  select string_agg(department.name, ', ' order by department.name)
  into assigned_departments
  from public.department_manager_assignments assignment
  join public.departments department
    on department.code = assignment.department_code
  where assignment.manager_user_id = old.id;

  if assigned_departments is not null then
    raise exception using
      errcode = '23514',
      constraint = 'department_manager_assignments_manager_required',
      message = format(
        'Reassign these departments before changing this manager account: %s',
        assigned_departments
      );
  end if;
  return new;
end;
$$;

create trigger users_protect_assigned_department_manager
before update of role, is_active on public.users
for each row execute function public.protect_assigned_department_manager();

-- Keep manager resolution correct even for a trusted database-side insert.
-- The application performs the same resolution so SQLite fixtures and the
-- returned request snapshot stay consistent.
create or replace function public.resolve_new_request_manager()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.assigned_manager_user_id is not null and exists (
    select 1 from public.users
    where id = new.assigned_manager_user_id
      and role = 'manager'
      and is_active is true
  ) then
    return new;
  end if;

  new.assigned_manager_user_id := null;
  if new.supervisor_email is not null then
    select id into new.assigned_manager_user_id
    from public.users
    where lower(email) = lower(trim(new.supervisor_email))
      and role = 'manager'
      and is_active is true
    order by id
    limit 1;
  end if;

  if new.assigned_manager_user_id is null then
    select manager.id into new.assigned_manager_user_id
    from public.department_manager_assignments assignment
    join public.users manager on manager.id = assignment.manager_user_id
    where assignment.department_code = new.department_code
      and manager.role = 'manager'
      and manager.is_active is true
    limit 1;
  end if;

  return new;
end;
$$;

create trigger leave_requests_resolve_manager
before insert on public.leave_requests
for each row execute function public.resolve_new_request_manager();

-- A mapped primary manager receives the actionable message. Direct mode
-- remains coverable in the application by all managers, but only the primary
-- manager is emailed; directors are the safe notification fallback when a
-- primary cannot be resolved.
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
            format('director-submission:%s:%s:%s', new.id, new.approval_cycle, recipient.id),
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

  if new.assigned_manager_user_id is not null then
    select * into recipient
    from public.users
    where id = new.assigned_manager_user_id
      and role = 'manager'
      and is_active is true;
    if found then
      perform public.enqueue_request_notification(
        format('direct-primary:%s:%s:%s', new.id, new.approval_cycle, recipient.id),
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
      format('direct-director:%s:%s:%s', new.id, new.approval_cycle, recipient.id),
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
        format('director:%s:%s:%s', request_row.id, request_row.approval_cycle, recipient.id),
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
        format('reopen-manager:%s:%s:%s', request_row.id, request_row.approval_cycle, recipient.id),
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
        format('reopen-director:%s:%s:%s', request_row.id, request_row.approval_cycle, recipient.id),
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
        format('reopen-submission:%s:%s:%s', request_row.id, request_row.approval_cycle, recipient.id),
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
        format('reopen-unassigned:%s:%s:%s', request_row.id, request_row.approval_cycle, recipient.id),
        'unassigned_request', request_row, recipient
      );
    end loop;
  end if;
  return new;
end;
$$;

create or replace function public.enqueue_assignee_account_change_review()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  request_row public.leave_requests%rowtype;
  recipient public.users%rowtype;
begin
  if old.role is not distinct from new.role
    and old.is_active is not distinct from new.is_active
  then
    return new;
  end if;

  for request_row in
    select request.*
    from public.leave_requests request
    where request.status = 'pending'
      and request.assigned_manager_user_id = new.id
      and (
        request.approval_mode = 'manager_one_step'
        or not exists (
          select 1 from public.approval_actions action
          where action.leave_request_id = request.id
            and action.approval_cycle = request.approval_cycle
            and action.stage = 'supervisor_review'
            and action.action = 'approve'
        )
      )
  loop
    if new.role = 'manager' and new.is_active is true then
      perform public.enqueue_request_notification(
        format('assignee-account:%s:%s:%s:%s', request_row.id, request_row.approval_cycle, new.id, md5(new.role || new.is_active::text || new.updated_at::text)),
        'manager_review', request_row, new
      );
    elsif request_row.approval_mode = 'manager_one_step' then
      for recipient in
        select * from public.users
        where role = 'director' and is_active is true
        order by id
      loop
        perform public.enqueue_request_notification(
          format('assignee-cover:%s:%s:%s:%s', request_row.id, request_row.approval_cycle, recipient.id, md5(new.role || new.is_active::text || new.updated_at::text)),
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
          format('assignee-unavailable:%s:%s:%s:%s', request_row.id, request_row.approval_cycle, recipient.id, md5(new.role || new.is_active::text || new.updated_at::text)),
          'unassigned_request', request_row, recipient
        );
      end loop;
    end if;
  end loop;
  return new;
end;
$$;

alter table public.department_manager_assignments enable row level security;
alter table public.department_manager_assignment_events enable row level security;
revoke all on public.department_manager_assignments from anon, authenticated;
revoke all on public.department_manager_assignment_events from anon, authenticated;
revoke all on function public.validate_department_manager_assignment()
  from public, anon, authenticated;
revoke all on function public.create_department_manager_assignment()
  from public, anon, authenticated;
revoke all on function public.protect_assigned_department_manager()
  from public, anon, authenticated;
revoke all on function public.resolve_new_request_manager()
  from public, anon, authenticated;
revoke all on function public.enqueue_initial_request_review()
  from public, anon, authenticated;
revoke all on function public.enqueue_followup_request_review()
  from public, anon, authenticated;
revoke all on function public.enqueue_assignee_account_change_review()
  from public, anon, authenticated;
revoke all on function public.enqueue_date_change_review()
  from public, anon, authenticated;
