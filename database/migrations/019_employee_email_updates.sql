-- Preserve immutable roster audit history when a director changes an
-- employee's current personal email. Leave-request email snapshots are not
-- rewritten by this migration or by the repository update operation.

create trigger employees_email_required_insert
before insert on employees
for each row
when new.email is null or trim(new.email) = ''
begin
  select raise(abort, 'Employee email is required');
end;

create trigger employees_email_required_update
before update of email on employees
for each row
when new.email is null or trim(new.email) = ''
begin
  select raise(abort, 'Employee email is required');
end;

create trigger employees_email_normalized_insert
before insert on employees
for each row
when new.email collate binary <> lower(trim(new.email)) collate binary
begin
  select raise(abort, 'Employee email must be normalized');
end;

create trigger employees_email_normalized_update
before update of email on employees
for each row
when new.email collate binary <> lower(trim(new.email)) collate binary
begin
  select raise(abort, 'Employee email must be normalized');
end;

drop trigger employee_roster_actions_prevent_update;
drop trigger employee_roster_actions_prevent_delete;

alter table employee_roster_actions
rename to employee_roster_actions_legacy;

drop index employee_roster_actions_employee_idx;

create table employee_roster_actions (
  id text primary key not null,
  employee_id text not null,
  action text not null
    check (action in ('create', 'archive', 'restore', 'update')),
  actor_user_id text not null references users(id) on delete restrict,
  before_snapshot text,
  after_snapshot text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint employee_roster_actions_snapshot_present check (
    before_snapshot is not null or after_snapshot is not null
  )
) strict;

insert into employee_roster_actions (
  id,
  employee_id,
  action,
  actor_user_id,
  before_snapshot,
  after_snapshot,
  created_at
)
select
  id,
  employee_id,
  action,
  actor_user_id,
  before_snapshot,
  after_snapshot,
  created_at
from employee_roster_actions_legacy;

drop table employee_roster_actions_legacy;

create index employee_roster_actions_employee_idx
  on employee_roster_actions (employee_id, created_at);

create trigger employee_roster_actions_prevent_update
before update on employee_roster_actions
begin
  select raise(abort, 'Employee roster actions are immutable');
end;

create trigger employee_roster_actions_prevent_delete
before delete on employee_roster_actions
begin
  select raise(abort, 'Employee roster actions are immutable');
end;
