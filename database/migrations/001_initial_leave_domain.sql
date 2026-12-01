create table departments (
  code text primary key not null,
  name text not null,
  is_active integer not null default 1 check (is_active in (0, 1)),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint departments_code_format check (
    length(code) between 1 and 64
    and code not glob '*[^a-z0-9_]*'
    and code not glob '_*'
    and code not glob '*_'
    and instr(code, '__') = 0
  ),
  constraint departments_name_not_blank check (trim(name) <> '')
) strict;

create table leave_types (
  code text primary key not null,
  name text not null,
  timing_mode text not null,
  duration_minutes integer,
  time_anchor text not null default 'none',
  is_active integer not null default 1 check (is_active in (0, 1)),
  display_order integer not null default 0,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint leave_types_code_format check (
    length(code) between 1 and 64
    and code not glob '*[^a-z0-9_]*'
    and code not glob '_*'
    and code not glob '*_'
    and instr(code, '__') = 0
  ),
  constraint leave_types_name_not_blank check (trim(name) <> ''),
  constraint leave_types_timing_mode check (timing_mode in ('full_day', 'timed')),
  constraint leave_types_time_anchor check (
    time_anchor in ('none', 'start_of_shift', 'end_of_shift')
  ),
  constraint leave_types_duration_positive check (
    duration_minutes is null or duration_minutes > 0
  ),
  constraint leave_types_full_day_rules check (
    timing_mode <> 'full_day' or (duration_minutes is null and time_anchor = 'none')
  ),
  constraint leave_types_timed_rules check (
    timing_mode <> 'timed' or time_anchor <> 'none' or duration_minutes is not null
  )
) strict;

create table leave_requests (
  id text primary key not null,
  external_request_id text not null,
  employee_name text not null,
  employee_email text collate nocase not null,
  department_code text not null references departments(code),
  leave_type_code text not null references leave_types(code),
  start_date text not null,
  end_date text not null,
  start_time text,
  end_time text,
  reason text not null,
  notes text not null default '',
  status text not null default 'pending',
  source text not null,
  payload_hash text not null,
  submitted_at text not null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint leave_requests_external_id_not_blank check (trim(external_request_id) <> ''),
  constraint leave_requests_employee_name_not_blank check (trim(employee_name) <> ''),
  constraint leave_requests_reason_not_blank check (trim(reason) <> ''),
  constraint leave_requests_start_date_format check (
    length(start_date) = 10 and strftime('%Y-%m-%d', start_date, '+0 days') = start_date
  ),
  constraint leave_requests_end_date_format check (
    length(end_date) = 10 and strftime('%Y-%m-%d', end_date, '+0 days') = end_date
  ),
  constraint leave_requests_date_order check (start_date <= end_date),
  constraint leave_requests_time_pair check ((start_time is null) = (end_time is null)),
  constraint leave_requests_start_time_format check (
    start_time is null
    or (
      length(start_time) = 5
      and start_time glob '[0-2][0-9]:[0-5][0-9]'
      and cast(substr(start_time, 1, 2) as integer) between 0 and 23
    )
  ),
  constraint leave_requests_end_time_format check (
    end_time is null
    or (
      length(end_time) = 5
      and end_time glob '[0-2][0-9]:[0-5][0-9]'
      and cast(substr(end_time, 1, 2) as integer) between 0 and 23
    )
  ),
  constraint leave_requests_timed_single_day check (
    start_time is null or start_date = end_date
  ),
  constraint leave_requests_time_order check (start_time is null or start_time < end_time),
  constraint leave_requests_status check (
    status in ('pending', 'approved', 'rejected', 'cancelled')
  ),
  constraint leave_requests_source_format check (
    length(source) between 1 and 64 and source not glob '*[^a-z0-9_]*'
  ),
  constraint leave_requests_payload_hash_format check (
    length(payload_hash) = 64 and payload_hash not glob '*[^a-f0-9]*'
  ),
  constraint leave_requests_source_external_id_unique unique (source, external_request_id)
) strict;

create table leave_request_status_history (
  id integer primary key,
  leave_request_id text not null references leave_requests(id) on delete cascade,
  previous_status text,
  new_status text not null,
  actor_type text not null,
  actor_user_id text,
  note text,
  changed_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint status_history_previous_status check (
    previous_status is null
    or previous_status in ('pending', 'approved', 'rejected', 'cancelled')
  ),
  constraint status_history_new_status check (
    new_status in ('pending', 'approved', 'rejected', 'cancelled')
  ),
  constraint status_history_actor_type check (
    actor_type in ('integration', 'hr_user', 'employee', 'system')
  )
) strict;

create index leave_requests_visible_range_idx on leave_requests (start_date, end_date);
create index leave_requests_department_idx on leave_requests (department_code);
create index leave_requests_employee_name_idx on leave_requests (employee_name);
create index leave_requests_leave_type_idx on leave_requests (leave_type_code);
create index leave_requests_status_idx on leave_requests (status);
create index leave_request_status_history_request_idx
  on leave_request_status_history (leave_request_id, changed_at desc);

create trigger departments_set_updated_at
after update on departments
for each row
when new.updated_at = old.updated_at
begin
  update departments
  set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where code = new.code;
end;

create trigger leave_types_set_updated_at
after update on leave_types
for each row
when new.updated_at = old.updated_at
begin
  update leave_types
  set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where code = new.code;
end;

create trigger leave_requests_set_updated_at
after update on leave_requests
for each row
when new.updated_at = old.updated_at
begin
  update leave_requests
  set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where id = new.id;
end;

create trigger leave_requests_audit_initial_status
after insert on leave_requests
for each row
begin
  insert into leave_request_status_history (
    leave_request_id,
    previous_status,
    new_status,
    actor_type
  ) values (
    new.id,
    null,
    new.status,
    'integration'
  );
end;

insert into leave_types (
  code,
  name,
  timing_mode,
  duration_minutes,
  time_anchor,
  display_order
) values
  ('full_day', 'Full-day leave', 'full_day', null, 'none', 10),
  ('one_hour_start_of_shift', 'One-Hour Permission - Start of Shift', 'timed', 60, 'start_of_shift', 20),
  ('one_hour_end_of_shift', 'One-Hour Permission - End of Shift', 'timed', 60, 'end_of_shift', 30),
  ('two_hour_start_of_shift', 'Two-Hour Permission - Start of Shift', 'timed', 120, 'start_of_shift', 40),
  ('two_hour_end_of_shift', 'Two-Hour Permission - End of Shift', 'timed', 120, 'end_of_shift', 50);
