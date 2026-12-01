create table calendar_preferences (
  id integer primary key not null check (id = 1),
  clinic_name text not null,
  week_starts_on integer not null default 0 check (week_starts_on in (0, 1)),
  highlight_friday integer not null default 1 check (highlight_friday in (0, 1)),
  count_pending_toward_limits integer not null default 1
    check (count_pending_toward_limits in (0, 1)),
  compact_events integer not null default 0 check (compact_events in (0, 1)),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint calendar_preferences_clinic_name_not_blank check (trim(clinic_name) <> '')
) strict;

create table leave_categories (
  code text primary key not null,
  name text not null collate nocase unique,
  color text not null,
  max_away_per_day integer not null default 2 check (max_away_per_day between 1 and 99),
  max_days_per_request integer not null default 30
    check (max_days_per_request between 1 and 366),
  is_active integer not null default 1 check (is_active in (0, 1)),
  display_order integer not null default 0,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint leave_categories_code_format check (
    length(code) between 1 and 64
    and code not glob '*[^a-z0-9_]*'
    and code not glob '_*'
    and code not glob '*_'
    and instr(code, '__') = 0
  ),
  constraint leave_categories_name_not_blank check (trim(name) <> ''),
  constraint leave_categories_color_hex check (
    length(color) = 7
    and substr(color, 1, 1) = '#'
    and lower(substr(color, 2)) not glob '*[^a-f0-9]*'
  )
) strict;

create table department_limits (
  department_code text primary key not null references departments(code) on delete cascade,
  max_away_per_day integer not null check (max_away_per_day between 1 and 99),
  warning_at integer not null check (warning_at between 1 and 99),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint department_limits_warning_order check (warning_at <= max_away_per_day)
) strict;

create trigger calendar_preferences_set_updated_at
after update on calendar_preferences
for each row
when new.updated_at = old.updated_at
begin
  update calendar_preferences
  set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where id = new.id;
end;

create trigger leave_categories_set_updated_at
after update on leave_categories
for each row
when new.updated_at = old.updated_at
begin
  update leave_categories
  set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where code = new.code;
end;

create trigger department_limits_set_updated_at
after update on department_limits
for each row
when new.updated_at = old.updated_at
begin
  update department_limits
  set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where department_code = new.department_code;
end;

insert into calendar_preferences (
  id,
  clinic_name,
  week_starts_on,
  highlight_friday,
  count_pending_toward_limits,
  compact_events
) values (1, 'Demo Dental Workspace', 0, 1, 1, 0);

insert into leave_categories (
  code,
  name,
  color,
  max_away_per_day,
  max_days_per_request,
  display_order
) values
  ('annual_leave', 'Annual Leave', '#2563eb', 3, 30, 10),
  ('sick_leave', 'Sick Leave', '#e11d48', 3, 30, 20),
  ('emergency_leave', 'Emergency Leave', '#ea580c', 2, 7, 30),
  ('unpaid_leave', 'Unpaid Leave', '#7c3aed', 2, 30, 40),
  ('permission', 'Permission', '#0891b2', 4, 1, 50),
  ('other', 'Other', '#64748b', 2, 14, 60);

insert into department_limits (department_code, max_away_per_day, warning_at) values
  ('doctors', 2, 1),
  ('nursing', 3, 2),
  ('radiology', 1, 1),
  ('sterilization', 1, 1),
  ('laboratory', 1, 1),
  ('reception', 2, 1);
