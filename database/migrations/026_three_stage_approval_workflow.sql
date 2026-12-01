-- SQLite parity for the fixed Direct Supervisor -> HR Manager -> Medical
-- Director workflow. Runtime production data is stored in Supabase Postgres;
-- this migration keeps the isolated repository fixtures structurally honest.

pragma foreign_keys = off;

-- SQLite cannot widen an inline CHECK constraint. Rebuild the strict users
-- table without changing existing ids, credentials, or account state.
drop trigger if exists users_set_updated_at;
drop trigger if exists users_prevent_last_active_director_update;
drop trigger if exists users_prevent_last_active_director_delete;
drop trigger if exists users_cancel_pending_email_changes_after_security_change;
drop trigger if exists users_protect_assigned_department_manager;
-- These triggers belong to another table but their SQL bodies query users;
-- drop them while the parent table name is briefly absent during the rebuild.
drop trigger if exists department_manager_assignments_validate_insert;
drop trigger if exists department_manager_assignments_validate_update;

create table users_three_stage (
  id text primary key not null,
  email text not null collate nocase unique,
  display_name text not null,
  role text not null
    check (role in ('viewer', 'manager', 'hr_manager', 'director')),
  password_hash text not null,
  password_salt text not null,
  must_change_password integer not null default 1
    check (must_change_password in (0, 1)),
  is_active integer not null default 1 check (is_active in (0, 1)),
  password_changed_at text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint users_email_not_blank check (trim(email) <> ''),
  constraint users_email_normalized check (email = lower(trim(email))),
  constraint users_display_name_not_blank check (trim(display_name) <> ''),
  constraint users_password_hash_not_blank check (trim(password_hash) <> ''),
  constraint users_password_salt_not_blank check (trim(password_salt) <> '')
) strict;

insert into users_three_stage (
  id, email, display_name, role, password_hash, password_salt,
  must_change_password, is_active, password_changed_at, created_at, updated_at
)
select
  id, email, display_name, role, password_hash, password_salt,
  must_change_password, is_active, password_changed_at, created_at, updated_at
from users;

drop table users;
alter table users_three_stage rename to users;

create index users_role_active_idx on users (role, is_active);

create trigger users_set_updated_at
after update on users
for each row
when new.updated_at = old.updated_at
begin
  update users
  set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where id = new.id;
end;

create trigger users_prevent_last_active_director_update
before update of role, is_active on users
for each row
when old.role = 'director'
  and old.is_active = 1
  and (new.role <> 'director' or new.is_active = 0)
  and (
    select count(*) from users
    where role = 'director' and is_active = 1
  ) = 1
begin
  select raise(abort, 'last_active_director');
end;

create trigger users_prevent_last_active_director_delete
before delete on users
for each row
when old.role = 'director'
  and old.is_active = 1
  and (
    select count(*) from users
    where role = 'director' and is_active = 1
  ) = 1
begin
  select raise(abort, 'last_active_director');
end;

create trigger users_cancel_pending_email_changes_after_security_change
after update of password_hash, password_salt, role, is_active on users
for each row
when old.password_hash <> new.password_hash
  or old.password_salt <> new.password_salt
  or old.role <> new.role
  or old.is_active <> new.is_active
begin
  insert into auth_email_change_events (
    id, request_id, user_id, event_type, old_email, new_email, created_at
  )
  select
    lower(hex(randomblob(16))), id, user_id, 'cancelled', old_email,
    new_email, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  from auth_email_change_requests
  where user_id = new.id and confirmed_at is null and cancelled_at is null;

  update auth_email_change_requests
  set cancelled_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where user_id = new.id and confirmed_at is null and cancelled_at is null;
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

-- Rebuild the immutable action table so its inline stage CHECK can include the
-- HR stage. The new verification fields are nullable to preserve the truth of
-- actions recorded before this workflow existed.
drop trigger if exists approval_actions_immutable_update;
drop trigger if exists approval_actions_immutable_delete;

create table approval_actions_three_stage (
  id integer primary key,
  leave_request_id text not null references leave_requests(id) on delete cascade,
  approval_cycle integer not null check (approval_cycle >= 1),
  stage text not null check (
    stage in (
      'manager_decision', 'supervisor_review', 'hr_review', 'director_review'
    )
  ),
  action text not null check (
    action in (
      'approve', 'reject', 'cancel', 'reopen',
      'override_approve', 'override_reject', 'assign', 'unassign'
    )
  ),
  actor_user_id text not null references users(id),
  target_user_id text references users(id),
  note text,
  coverage_confirmed integer check (coverage_confirmed in (0, 1)),
  balance_verified integer check (balance_verified in (0, 1)),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint approval_actions_note_not_blank check (
    note is null or trim(note) <> ''
  ),
  constraint approval_actions_coverage_stage check (
    coverage_confirmed is null or stage = 'supervisor_review'
  ),
  constraint approval_actions_balance_stage check (
    balance_verified is null or stage = 'hr_review'
  )
) strict;

insert into approval_actions_three_stage (
  id, leave_request_id, approval_cycle, stage, action, actor_user_id,
  target_user_id, note, coverage_confirmed, balance_verified, created_at
)
select
  id, leave_request_id, approval_cycle, stage, action, actor_user_id,
  target_user_id, note, null, null, created_at
from approval_actions;

drop table approval_actions;
alter table approval_actions_three_stage rename to approval_actions;

create index approval_actions_request_cycle_idx
  on approval_actions (leave_request_id, approval_cycle, created_at, id);

create trigger approval_actions_immutable_update
before update on approval_actions
begin
  select raise(abort, 'approval actions are immutable');
end;

create trigger approval_actions_immutable_delete
before delete on approval_actions
begin
  select raise(abort, 'approval actions are immutable');
end;

create trigger approval_actions_require_supervisor_coverage
before insert on approval_actions
for each row
when new.stage = 'supervisor_review'
  and new.action = 'approve'
  and coalesce(new.coverage_confirmed, 0) <> 1
begin
  select raise(abort, 'supervisor approval requires confirmed coverage');
end;

create trigger approval_actions_require_hr_balance_verification
before insert on approval_actions
for each row
when new.stage = 'hr_review'
  and new.action = 'approve'
  and coalesce(new.balance_verified, 0) <> 1
begin
  select raise(abort, 'HR approval requires verified leave or excuse balance');
end;

create trigger approval_actions_prevent_early_override
before insert on approval_actions
for each row
when new.stage in ('supervisor_review', 'hr_review')
  and new.action in ('override_approve', 'override_reject')
begin
  select raise(abort, 'Supervisor and HR review stages cannot be bypassed');
end;

create trigger approval_actions_require_supervisor_actor
before insert on approval_actions
for each row
when new.stage = 'supervisor_review'
  and new.action in ('approve', 'reject')
  and not exists (
    select 1 from users
    where id = new.actor_user_id and role = 'manager' and is_active = 1
  )
begin
  select raise(abort, 'An active direct supervisor must decide this stage');
end;

create trigger approval_actions_require_hr_actor
before insert on approval_actions
for each row
when new.stage = 'hr_review'
  and new.action in ('approve', 'reject')
  and not exists (
    select 1 from users
    where id = new.actor_user_id and role = 'hr_manager' and is_active = 1
  )
begin
  select raise(abort, 'An active HR manager must decide this stage');
end;

create trigger approval_actions_require_director_actor
before insert on approval_actions
for each row
when new.stage = 'director_review'
  and new.action in ('approve', 'reject')
  and not exists (
    select 1 from users
    where id = new.actor_user_id and role = 'director' and is_active = 1
  )
begin
  select raise(abort, 'An active medical director must decide this stage');
end;

-- The staged workflow is now the only workflow for new and in-progress work.
-- Completed rows retain their historical mode; reopening code starts a new
-- staged cycle. Bump pending versions so pre-migration actions conflict.
update workflow_preferences
set approval_mode = 'supervisor_then_director';

update leave_requests
set approval_mode = 'supervisor_then_director', version = version + 1
where status = 'pending';

create trigger workflow_preferences_require_three_stage_insert
before insert on workflow_preferences
for each row
when new.approval_mode <> 'supervisor_then_director'
begin
  select raise(abort, 'The three-stage approval workflow is required');
end;

create trigger workflow_preferences_require_three_stage_update
before update of approval_mode on workflow_preferences
for each row
when new.approval_mode <> 'supervisor_then_director'
begin
  select raise(abort, 'The three-stage approval workflow is required');
end;

create trigger leave_requests_force_three_stage_insert
after insert on leave_requests
for each row
when new.approval_mode <> 'supervisor_then_director'
begin
  update leave_requests
  set approval_mode = 'supervisor_then_director'
  where id = new.id;
end;

create trigger leave_requests_force_three_stage_new_cycle
after update of status, approval_cycle on leave_requests
for each row
when new.status = 'pending'
  and (old.status <> 'pending' or new.approval_cycle <> old.approval_cycle)
  and new.approval_mode <> 'supervisor_then_director'
begin
  update leave_requests
  set approval_mode = 'supervisor_then_director'
  where id = new.id;
end;

pragma foreign_keys = on;
pragma foreign_key_check;
