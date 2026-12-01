-- Immutable audit records for director corrections to leave-request dates.
-- Date corrections create a new approval cycle so annual-leave snapshots and
-- ledger rows from earlier revisions remain immutable and traceable.

create table leave_request_date_changes (
  id text primary key not null,
  leave_request_id text not null
    references leave_requests(id) on delete restrict,
  previous_approval_cycle integer not null,
  new_approval_cycle integer not null,
  previous_start_date text not null,
  previous_end_date text not null,
  new_start_date text not null,
  new_end_date text not null,
  request_status text not null,
  actor_user_id text not null references users(id) on delete restrict,
  note text not null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint leave_request_date_changes_previous_cycle_positive check (
    previous_approval_cycle >= 1
  ),
  constraint leave_request_date_changes_new_cycle_check check (
    new_approval_cycle = previous_approval_cycle + 1
  ),
  constraint leave_request_date_changes_previous_start_format check (
    length(previous_start_date) = 10
    and strftime('%Y-%m-%d', previous_start_date, '+0 days') = previous_start_date
  ),
  constraint leave_request_date_changes_previous_end_format check (
    length(previous_end_date) = 10
    and strftime('%Y-%m-%d', previous_end_date, '+0 days') = previous_end_date
  ),
  constraint leave_request_date_changes_new_start_format check (
    length(new_start_date) = 10
    and strftime('%Y-%m-%d', new_start_date, '+0 days') = new_start_date
  ),
  constraint leave_request_date_changes_new_end_format check (
    length(new_end_date) = 10
    and strftime('%Y-%m-%d', new_end_date, '+0 days') = new_end_date
  ),
  constraint leave_request_date_changes_date_order check (
    previous_start_date <= previous_end_date
    and new_start_date <= new_end_date
  ),
  constraint leave_request_date_changes_changed check (
    previous_start_date <> new_start_date
    or previous_end_date <> new_end_date
  ),
  constraint leave_request_date_changes_status_check check (
    request_status in ('pending', 'approved', 'rejected', 'cancelled')
  ),
  constraint leave_request_date_changes_note_not_blank check (
    trim(note) <> ''
  )
) strict;

create index leave_request_date_changes_request_idx
  on leave_request_date_changes (leave_request_id, created_at, id);

create trigger leave_request_date_changes_immutable_update
before update on leave_request_date_changes
for each row
begin
  select raise(abort, 'leave request date changes are immutable');
end;

create trigger leave_request_date_changes_immutable_delete
before delete on leave_request_date_changes
for each row
begin
  select raise(abort, 'leave request date changes are immutable');
end;
