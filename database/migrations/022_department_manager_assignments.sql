create table department_manager_assignments (
  department_code text primary key not null
    references departments(code) on delete cascade,
  manager_user_id text references users(id) on delete restrict,
  version integer not null default 1 check (version >= 1),
  updated_by_user_id text references users(id) on delete set null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) strict;

insert into department_manager_assignments (department_code)
select code from departments;

create index department_manager_assignments_manager_idx
  on department_manager_assignments(manager_user_id);

create table department_manager_assignment_events (
  id text primary key not null,
  department_code text not null references departments(code) on delete cascade,
  previous_manager_user_id text references users(id) on delete set null,
  new_manager_user_id text references users(id) on delete set null,
  actor_user_id text references users(id) on delete set null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) strict;

create index department_manager_assignment_events_department_idx
  on department_manager_assignment_events(department_code, created_at desc);

create trigger departments_create_manager_assignment
after insert on departments
begin
  insert into department_manager_assignments (department_code)
  values (new.code);
end;

create trigger department_manager_assignments_validate_insert
before insert on department_manager_assignments
when new.manager_user_id is not null
begin
  select case when not exists (
    select 1 from users
    where id = new.manager_user_id and role = 'manager' and is_active = 1
  ) then raise(abort, 'Department manager must be an active manager account') end;
end;

create trigger department_manager_assignments_validate_update
before update of manager_user_id on department_manager_assignments
when new.manager_user_id is not null
begin
  select case when not exists (
    select 1 from users
    where id = new.manager_user_id and role = 'manager' and is_active = 1
  ) then raise(abort, 'Department manager must be an active manager account') end;
end;

create trigger department_manager_assignment_events_immutable_update
before update on department_manager_assignment_events
begin
  select raise(abort, 'Department manager assignment events are immutable');
end;

create trigger department_manager_assignment_events_immutable_delete
before delete on department_manager_assignment_events
begin
  select raise(abort, 'Department manager assignment events are immutable');
end;

create trigger users_protect_assigned_department_manager
before update of role, is_active on users
when (new.role <> 'manager' or new.is_active <> 1)
  and exists (
    select 1 from department_manager_assignments
    where manager_user_id = old.id
  )
begin
  select raise(abort, 'manager_has_departments');
end;
