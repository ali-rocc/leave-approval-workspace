create table employees (
  id text primary key not null,
  display_name text not null collate nocase,
  email text collate nocase,
  department_code text not null references departments(code) on delete restrict,
  is_active integer not null default 1 check (is_active in (0, 1)),
  archived_at text,
  version integer not null default 1 check (version >= 1),
  created_by_user_id text references users(id) on delete set null,
  updated_by_user_id text references users(id) on delete set null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint employees_id_not_blank check (
    length(trim(id)) between 1 and 64
  ),
  constraint employees_display_name_not_blank check (
    length(trim(display_name)) between 1 and 120
  ),
  constraint employees_email_format check (
    email is null
    or (
      length(trim(email)) between 3 and 254
      and instr(email, '@') > 1
    )
  ),
  constraint employees_archive_state check (
    (is_active = 1 and archived_at is null)
    or (is_active = 0 and archived_at is not null)
  ),
  constraint employees_department_name_unique
    unique (department_code, display_name)
) strict;

create unique index employees_email_unique
  on employees (lower(email))
  where email is not null;
create index employees_department_active_idx
  on employees (department_code, is_active, display_name);

create trigger employees_set_updated_at
after update on employees
for each row
when new.updated_at = old.updated_at
begin
  update employees
  set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where id = new.id;
end;

insert into employees (
  id, display_name, email, department_code, is_active, archived_at
)
select
  'doctor:' || code,
  display_name,
  replace(code, 'sample_', 'doctor.') || '@example.test',
  'doctors',
  is_active,
  case when is_active = 0 then strftime('%Y-%m-%dT%H:%M:%fZ', 'now') end
from doctors;

insert into employees (id, display_name, email, department_code) values
  ('nursing:sample_alpha', 'Sample Dental Assistant Alpha', 'assistant.alpha@example.test', 'nursing'),
  ('nursing:sample_bravo', 'Sample Dental Assistant Bravo', 'assistant.bravo@example.test', 'nursing'),
  ('nursing:sample_charlie', 'Sample Dental Assistant Charlie', 'assistant.charlie@example.test', 'nursing'),
  ('nursing:sample_delta', 'Sample Dental Assistant Delta', 'assistant.delta@example.test', 'nursing'),
  ('radiology:sample_alpha', 'Sample Radiology Alpha', 'radiology.alpha@example.test', 'radiology'),
  ('radiology:sample_bravo', 'Sample Radiology Bravo', 'radiology.bravo@example.test', 'radiology'),
  ('sterilization:sample_alpha', 'Sample Sterilization Alpha', 'sterilization.alpha@example.test', 'sterilization'),
  ('sterilization:sample_bravo', 'Sample Sterilization Bravo', 'sterilization.bravo@example.test', 'sterilization'),
  ('laboratory:sample_alpha', 'Sample Laboratory Alpha', 'laboratory.alpha@example.test', 'laboratory'),
  ('laboratory:sample_bravo', 'Sample Laboratory Bravo', 'laboratory.bravo@example.test', 'laboratory'),
  ('reception:sample_alpha', 'Sample Reception Alpha', 'reception.alpha@example.test', 'reception'),
  ('reception:sample_bravo', 'Sample Reception Bravo', 'reception.bravo@example.test', 'reception'),
  ('reception:sample_charlie', 'Sample Reception Charlie', 'reception.charlie@example.test', 'reception');

alter table doctors
add column employee_id text references employees(id) on delete restrict;

update doctors
set employee_id = 'doctor:' || code;

create unique index doctors_employee_id_unique
  on doctors (employee_id)
  where employee_id is not null;

create table employee_aliases (
  employee_id text not null references employees(id) on delete cascade,
  alias text not null collate nocase,
  normalized_alias text not null collate nocase,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint employee_aliases_alias_not_blank check (trim(alias) <> ''),
  constraint employee_aliases_normalized_not_blank check (
    trim(normalized_alias) <> ''
  ),
  primary key (employee_id, normalized_alias)
) strict;

create index employee_aliases_normalized_idx
  on employee_aliases (normalized_alias, employee_id);

insert into employee_aliases (employee_id, alias, normalized_alias)
select id, display_name, lower(trim(display_name))
from employees;

insert or ignore into employee_aliases (employee_id, alias, normalized_alias)
select d.employee_id, a.normalized_alias, lower(trim(a.normalized_alias))
from doctor_aliases a
join doctors d on d.code = a.doctor_code
where d.employee_id is not null;

alter table leave_requests
add column employee_id text references employees(id) on delete set null;

create index leave_requests_employee_id_idx
  on leave_requests (employee_id, start_date, end_date);

update leave_requests
set employee_id = (
  select e.id
  from employees e
  where e.is_active = 1
    and e.email is not null
    and lower(e.email) = lower(leave_requests.employee_email)
  limit 1
)
where employee_id is null
  and exists (
    select 1
    from employees e
    where e.is_active = 1
      and e.email is not null
      and lower(e.email) = lower(leave_requests.employee_email)
  );

update leave_requests
set employee_id = (
  select e.id
  from employees e
  where e.is_active = 1
    and e.department_code = leave_requests.department_code
    and lower(trim(e.display_name)) = lower(trim(leave_requests.employee_name))
  limit 1
)
where employee_id is null
  and 1 = (
    select count(*)
    from employees e
    where e.is_active = 1
      and e.department_code = leave_requests.department_code
      and lower(trim(e.display_name)) = lower(trim(leave_requests.employee_name))
  );

create table employee_roster_actions (
  id text primary key not null,
  employee_id text not null,
  action text not null check (action in ('create', 'archive', 'restore')),
  actor_user_id text not null references users(id) on delete restrict,
  before_snapshot text,
  after_snapshot text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint employee_roster_actions_snapshot_present check (
    before_snapshot is not null or after_snapshot is not null
  )
) strict;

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

update department_limits
set staff_count = (
  select count(*)
  from employees e
  where e.department_code = department_limits.department_code
    and e.is_active = 1
);
