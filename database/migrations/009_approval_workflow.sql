create table workflow_preferences (
  id integer primary key not null check (id = 1),
  approval_mode text not null default 'manager_one_step'
    check (approval_mode in ('manager_one_step', 'supervisor_then_director')),
  updated_by_user_id text references users(id) on delete set null,
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) strict;

insert into workflow_preferences (id, approval_mode)
values (1, 'manager_one_step');

alter table leave_requests
add column supervisor_email text collate nocase
check (
  supervisor_email is null
  or (
    length(trim(supervisor_email)) between 3 and 254
    and instr(supervisor_email, '@') > 1
  )
);

alter table leave_requests
add column approval_mode text not null default 'manager_one_step'
check (approval_mode in ('manager_one_step', 'supervisor_then_director'));

alter table leave_requests
add column approval_cycle integer not null default 1
check (approval_cycle >= 1);

alter table leave_requests
add column version integer not null default 1
check (version >= 1);

alter table leave_requests
add column assigned_manager_user_id text references users(id) on delete set null;

create table approval_actions (
  id integer primary key,
  leave_request_id text not null references leave_requests(id) on delete cascade,
  approval_cycle integer not null check (approval_cycle >= 1),
  stage text not null
    check (stage in ('manager_decision', 'supervisor_review', 'director_review')),
  action text not null
    check (
      action in (
        'approve', 'reject', 'cancel', 'reopen',
        'override_approve', 'override_reject', 'assign', 'unassign'
      )
    ),
  actor_user_id text not null references users(id),
  target_user_id text references users(id),
  note text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint approval_actions_note_not_blank check (
    note is null or trim(note) <> ''
  )
) strict;

create index leave_requests_approval_queue_idx
  on leave_requests (approval_mode, status, assigned_manager_user_id, submitted_at);
create index leave_requests_supervisor_email_idx
  on leave_requests (supervisor_email);
create index approval_actions_request_cycle_idx
  on approval_actions (leave_request_id, approval_cycle, created_at, id);

create trigger workflow_preferences_set_updated_at
after update on workflow_preferences
for each row
when new.updated_at = old.updated_at
begin
  update workflow_preferences
  set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where id = new.id;
end;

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
