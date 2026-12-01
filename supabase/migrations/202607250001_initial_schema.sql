-- Fresh Supabase/Postgres schema for the leave approval application.
--
-- This migration intentionally contains synthetic placeholder roster data only.
-- Browser clients receive no table policies; all application access goes through
-- authenticated Next.js server routes using the Supabase transaction pooler.

create function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create function public.prevent_immutable_change()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception using
    errcode = '55000',
    message = tg_table_name || ' rows are immutable';
end;
$$;

create table public.departments (
  code text primary key,
  name text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint departments_code_format check (
    code ~ '^[a-z0-9]+(?:_[a-z0-9]+)*$'
    and length(code) between 1 and 64
  ),
  constraint departments_name_not_blank check (btrim(name) <> '')
);

create table public.leave_types (
  code text primary key,
  name text not null,
  timing_mode text not null,
  duration_minutes integer,
  time_anchor text not null default 'none',
  is_active boolean not null default true,
  display_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint leave_types_code_format check (
    code ~ '^[a-z0-9]+(?:_[a-z0-9]+)*$'
    and length(code) between 1 and 64
  ),
  constraint leave_types_name_not_blank check (btrim(name) <> ''),
  constraint leave_types_timing_mode check (
    timing_mode in ('full_day', 'timed')
  ),
  constraint leave_types_time_anchor check (
    time_anchor in ('none', 'start_of_shift', 'end_of_shift')
  ),
  constraint leave_types_duration_positive check (
    duration_minutes is null or duration_minutes > 0
  ),
  constraint leave_types_full_day_rules check (
    timing_mode <> 'full_day'
    or (duration_minutes is null and time_anchor = 'none')
  ),
  constraint leave_types_timed_rules check (
    timing_mode <> 'timed'
    or time_anchor <> 'none'
    or duration_minutes is not null
  )
);

create table public.leave_categories (
  code text primary key,
  name text not null,
  color text not null,
  max_away_per_day integer not null default 2,
  max_days_per_request integer not null default 30,
  is_active boolean not null default true,
  display_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint leave_categories_code_format check (
    code ~ '^[a-z0-9]+(?:_[a-z0-9]+)*$'
    and length(code) between 1 and 64
  ),
  constraint leave_categories_name_not_blank check (btrim(name) <> ''),
  constraint leave_categories_color_hex check (color ~ '^#[A-Fa-f0-9]{6}$'),
  constraint leave_categories_max_away check (max_away_per_day between 1 and 99),
  constraint leave_categories_max_days check (max_days_per_request between 1 and 366)
);

create unique index leave_categories_name_unique
  on public.leave_categories (lower(name));

create table public.calendar_preferences (
  id smallint primary key check (id = 1),
  clinic_name text not null,
  week_starts_on smallint not null default 6,
  highlight_friday boolean not null default true,
  count_pending_toward_limits boolean not null default true,
  compact_events boolean not null default false,
  updated_at timestamptz not null default now(),
  constraint calendar_preferences_week_start check (
    week_starts_on in (0, 1, 6)
  ),
  constraint calendar_preferences_clinic_name_not_blank check (
    btrim(clinic_name) <> ''
  )
);

create table public.department_limits (
  department_code text primary key
    references public.departments(code) on delete cascade,
  max_away_per_day integer not null,
  warning_at integer not null,
  color text not null default '#64748b',
  staff_count integer not null default 1,
  updated_at timestamptz not null default now(),
  constraint department_limits_max_away check (
    max_away_per_day between 1 and 99
  ),
  constraint department_limits_warning check (warning_at between 1 and 99),
  constraint department_limits_warning_order check (
    warning_at <= max_away_per_day
  ),
  constraint department_limits_color_hex check (color ~ '^#[A-Fa-f0-9]{6}$'),
  constraint department_limits_staff_count check (staff_count between 0 and 999)
);

create table public.users (
  id text primary key default gen_random_uuid()::text,
  email text not null,
  display_name text not null,
  role text not null,
  password_hash text not null,
  password_salt text not null,
  must_change_password boolean not null default true,
  is_active boolean not null default true,
  password_changed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint users_email_not_blank check (btrim(email) <> ''),
  constraint users_email_normalized check (email = lower(btrim(email))),
  constraint users_display_name_not_blank check (btrim(display_name) <> ''),
  constraint users_role check (role in ('viewer', 'manager', 'director')),
  constraint users_password_hash_not_blank check (btrim(password_hash) <> ''),
  constraint users_password_salt_not_blank check (btrim(password_salt) <> '')
);

create unique index users_email_unique on public.users (lower(email));
create index users_role_active_idx on public.users (role, is_active);

create table public.auth_sessions (
  id text primary key default gen_random_uuid()::text,
  token_hash text not null unique,
  user_id text not null references public.users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  constraint auth_sessions_token_hash_format check (
    token_hash ~ '^[a-f0-9]{64}$'
  )
);

create index auth_sessions_user_idx
  on public.auth_sessions (user_id, expires_at desc);
create index auth_sessions_expiry_idx
  on public.auth_sessions (expires_at)
  where revoked_at is null;

create table public.auth_login_throttles (
  key_hash text primary key,
  failed_attempts integer not null,
  window_started_at timestamptz not null,
  blocked_until timestamptz,
  updated_at timestamptz not null default now(),
  constraint auth_login_throttles_failed_attempts check (failed_attempts >= 0),
  constraint auth_login_throttles_key_hash_format check (
    key_hash ~ '^[a-f0-9]{64}$'
  )
);

create table public.workflow_preferences (
  id smallint primary key check (id = 1),
  approval_mode text not null default 'supervisor_then_director',
  updated_by_user_id text references public.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint workflow_preferences_approval_mode check (
    approval_mode in ('manager_one_step', 'supervisor_then_director')
  )
);

create table public.employees (
  id text primary key default gen_random_uuid()::text,
  display_name text not null,
  email text,
  department_code text not null
    references public.departments(code) on delete restrict,
  is_active boolean not null default true,
  archived_at timestamptz,
  version integer not null default 1,
  created_by_user_id text references public.users(id) on delete set null,
  updated_by_user_id text references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint employees_id_not_blank check (length(btrim(id)) between 1 and 64),
  constraint employees_display_name_not_blank check (
    length(btrim(display_name)) between 1 and 120
  ),
  constraint employees_email_format check (
    email is null
    or (
      length(btrim(email)) between 3 and 254
      and position('@' in email) > 1
      and email = lower(btrim(email))
    )
  ),
  constraint employees_archive_state check (
    (is_active and archived_at is null)
    or (not is_active and archived_at is not null)
  ),
  constraint employees_version_positive check (version >= 1)
);

create unique index employees_email_unique
  on public.employees (lower(email))
  where email is not null;
create unique index employees_department_name_unique
  on public.employees (department_code, lower(display_name));
create index employees_department_active_idx
  on public.employees (department_code, is_active, display_name);

create table public.employee_aliases (
  employee_id text not null references public.employees(id) on delete cascade,
  alias text not null,
  normalized_alias text not null,
  created_at timestamptz not null default now(),
  primary key (employee_id, normalized_alias),
  constraint employee_aliases_alias_not_blank check (btrim(alias) <> ''),
  constraint employee_aliases_normalized_not_blank check (
    btrim(normalized_alias) <> ''
  ),
  constraint employee_aliases_normalized_lowercase check (
    normalized_alias = lower(btrim(normalized_alias))
  )
);

create index employee_aliases_normalized_idx
  on public.employee_aliases (normalized_alias, employee_id);

create table public.doctors (
  code text primary key,
  display_name text not null,
  specialty text not null,
  alternating_week_anchor date,
  source_note text not null default '',
  is_active boolean not null default true,
  employee_id text unique references public.employees(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint doctors_code_format check (
    code ~ '^[a-z0-9]+(?:_[a-z0-9]+)*$'
    and length(code) between 1 and 64
  ),
  constraint doctors_display_name_not_blank check (btrim(display_name) <> ''),
  constraint doctors_specialty_not_blank check (btrim(specialty) <> '')
);

create unique index doctors_display_name_unique
  on public.doctors (lower(display_name));

create table public.doctor_aliases (
  normalized_alias text primary key,
  doctor_code text not null references public.doctors(code) on delete cascade,
  constraint doctor_aliases_not_blank check (btrim(normalized_alias) <> ''),
  constraint doctor_aliases_normalized_lowercase check (
    normalized_alias = lower(btrim(normalized_alias))
  )
);

create index doctor_aliases_doctor_idx
  on public.doctor_aliases (doctor_code);

create table public.doctor_schedule_entries (
  id bigint generated by default as identity primary key,
  doctor_code text not null references public.doctors(code) on delete cascade,
  weekday smallint not null,
  clinics text not null,
  time_label text,
  recurrence text not null default 'weekly',
  constraint doctor_schedule_weekday check (weekday between 0 and 6),
  constraint doctor_schedule_clinics_not_blank check (btrim(clinics) <> ''),
  constraint doctor_schedule_time_label_not_blank check (
    time_label is null or btrim(time_label) <> ''
  ),
  constraint doctor_schedule_recurrence check (
    recurrence in ('weekly', 'alternating')
  ),
  constraint doctor_schedule_unique_day unique (doctor_code, weekday)
);

create index doctor_schedule_entries_doctor_idx
  on public.doctor_schedule_entries (doctor_code, weekday);

create table public.leave_requests (
  id text primary key default gen_random_uuid()::text,
  external_request_id text not null,
  employee_id text references public.employees(id) on delete set null,
  employee_name text not null,
  employee_email text not null,
  department_code text not null references public.departments(code),
  leave_type_code text not null references public.leave_types(code),
  leave_category text,
  start_date date not null,
  end_date date not null,
  start_time time,
  end_time time,
  reason text not null,
  notes text not null default '',
  document_url text,
  status text not null default 'pending',
  source text not null,
  payload_hash text not null,
  submitted_at timestamptz not null,
  supervisor_email text,
  approval_mode text not null default 'supervisor_then_director',
  approval_cycle integer not null default 1,
  version integer not null default 1,
  assigned_manager_user_id text references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint leave_requests_external_id_not_blank check (
    btrim(external_request_id) <> ''
  ),
  constraint leave_requests_employee_name_not_blank check (
    btrim(employee_name) <> ''
  ),
  constraint leave_requests_employee_email_format check (
    length(btrim(employee_email)) between 3 and 254
    and position('@' in employee_email) > 1
    and employee_email = lower(btrim(employee_email))
  ),
  constraint leave_requests_reason_not_blank check (btrim(reason) <> ''),
  constraint leave_requests_date_order check (start_date <= end_date),
  constraint leave_requests_time_pair check (
    (start_time is null) = (end_time is null)
  ),
  constraint leave_requests_timed_single_day check (
    start_time is null or start_date = end_date
  ),
  constraint leave_requests_time_order check (
    start_time is null or start_time < end_time
  ),
  constraint leave_requests_category_length check (
    leave_category is null
    or length(btrim(leave_category)) between 1 and 100
  ),
  constraint leave_requests_document_url_length check (
    document_url is null or length(document_url) <= 2048
  ),
  constraint leave_requests_status check (
    status in ('pending', 'approved', 'rejected', 'cancelled')
  ),
  constraint leave_requests_source_format check (
    source ~ '^[a-z0-9_]{1,64}$'
  ),
  constraint leave_requests_payload_hash_format check (
    payload_hash ~ '^[a-f0-9]{64}$'
  ),
  constraint leave_requests_supervisor_email_format check (
    supervisor_email is null
    or (
      length(btrim(supervisor_email)) between 3 and 254
      and position('@' in supervisor_email) > 1
      and supervisor_email = lower(btrim(supervisor_email))
    )
  ),
  constraint leave_requests_approval_mode check (
    approval_mode in ('manager_one_step', 'supervisor_then_director')
  ),
  constraint leave_requests_approval_cycle_positive check (approval_cycle >= 1),
  constraint leave_requests_version_positive check (version >= 1),
  constraint leave_requests_source_external_id_unique unique (
    source,
    external_request_id
  )
);

create index leave_requests_visible_range_idx
  on public.leave_requests (start_date, end_date);
create index leave_requests_department_idx
  on public.leave_requests (department_code);
create index leave_requests_employee_name_idx
  on public.leave_requests (employee_name);
create index leave_requests_employee_id_idx
  on public.leave_requests (employee_id, start_date, end_date);
create index leave_requests_leave_type_idx
  on public.leave_requests (leave_type_code);
create index leave_requests_status_idx
  on public.leave_requests (status);
create index leave_requests_approval_queue_idx
  on public.leave_requests (
    approval_mode,
    status,
    assigned_manager_user_id,
    submitted_at
  );
create index leave_requests_supervisor_email_idx
  on public.leave_requests (lower(supervisor_email));

create table public.leave_request_status_history (
  id bigint generated by default as identity primary key,
  leave_request_id text not null
    references public.leave_requests(id) on delete cascade,
  previous_status text,
  new_status text not null,
  actor_type text not null,
  actor_user_id text,
  note text,
  changed_at timestamptz not null default now(),
  constraint status_history_previous_status check (
    previous_status is null
    or previous_status in ('pending', 'approved', 'rejected', 'cancelled')
  ),
  constraint status_history_new_status check (
    new_status in ('pending', 'approved', 'rejected', 'cancelled')
  ),
  constraint status_history_actor_type check (
    actor_type in ('integration', 'hr_user', 'employee', 'system')
  ),
  constraint status_history_note_not_blank check (
    note is null or btrim(note) <> ''
  )
);

create index leave_request_status_history_request_idx
  on public.leave_request_status_history (leave_request_id, changed_at desc);

create table public.approval_actions (
  id bigint generated by default as identity primary key,
  leave_request_id text not null
    references public.leave_requests(id) on delete cascade,
  approval_cycle integer not null,
  stage text not null,
  action text not null,
  actor_user_id text not null references public.users(id),
  target_user_id text references public.users(id),
  note text,
  created_at timestamptz not null default now(),
  constraint approval_actions_cycle_positive check (approval_cycle >= 1),
  constraint approval_actions_stage check (
    stage in ('manager_decision', 'supervisor_review', 'director_review')
  ),
  constraint approval_actions_action check (
    action in (
      'approve',
      'reject',
      'cancel',
      'reopen',
      'override_approve',
      'override_reject',
      'assign',
      'unassign'
    )
  ),
  constraint approval_actions_note_not_blank check (
    note is null or btrim(note) <> ''
  )
);

create index approval_actions_request_cycle_idx
  on public.approval_actions (
    leave_request_id,
    approval_cycle,
    created_at,
    id
  );

create table public.employee_roster_actions (
  id text primary key default gen_random_uuid()::text,
  employee_id text not null,
  action text not null,
  actor_user_id text not null references public.users(id) on delete restrict,
  before_snapshot text,
  after_snapshot text,
  created_at timestamptz not null default now(),
  constraint employee_roster_actions_action check (
    action in ('create', 'archive', 'restore')
  ),
  constraint employee_roster_actions_snapshot_present check (
    before_snapshot is not null or after_snapshot is not null
  )
);

create index employee_roster_actions_employee_idx
  on public.employee_roster_actions (employee_id, created_at);

create function public.audit_initial_leave_status()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  insert into public.leave_request_status_history (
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
  return new;
end;
$$;

create function public.enforce_last_active_director()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  active_directors integer;
begin
  if tg_op = 'DELETE' then
    if old.role <> 'director' or not old.is_active then
      return old;
    end if;
  else
    if old.role <> 'director'
      or not old.is_active
      or (new.role = 'director' and new.is_active)
    then
      return new;
    end if;
  end if;

  -- Serialize destructive director changes, including writes made outside the
  -- application repository, so two concurrent transactions cannot both
  -- observe two directors and leave the workspace with none.
  perform pg_advisory_xact_lock(74192501);

  select count(*) into active_directors
  from public.users
  where role = 'director' and is_active;

  if active_directors <= 1 then
    raise exception using
      errcode = '23514',
      message = 'last_active_director';
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create trigger departments_set_updated_at
before update on public.departments
for each row execute function public.set_updated_at();

create trigger leave_types_set_updated_at
before update on public.leave_types
for each row execute function public.set_updated_at();

create trigger leave_categories_set_updated_at
before update on public.leave_categories
for each row execute function public.set_updated_at();

create trigger calendar_preferences_set_updated_at
before update on public.calendar_preferences
for each row execute function public.set_updated_at();

create trigger department_limits_set_updated_at
before update on public.department_limits
for each row execute function public.set_updated_at();

create trigger users_set_updated_at
before update on public.users
for each row execute function public.set_updated_at();

create trigger auth_login_throttles_set_updated_at
before update on public.auth_login_throttles
for each row execute function public.set_updated_at();

create trigger workflow_preferences_set_updated_at
before update on public.workflow_preferences
for each row execute function public.set_updated_at();

create trigger employees_set_updated_at
before update on public.employees
for each row execute function public.set_updated_at();

create trigger doctors_set_updated_at
before update on public.doctors
for each row execute function public.set_updated_at();

create trigger leave_requests_set_updated_at
before update on public.leave_requests
for each row execute function public.set_updated_at();

create trigger leave_requests_audit_initial_status
after insert on public.leave_requests
for each row execute function public.audit_initial_leave_status();

create trigger users_prevent_last_active_director_update
before update of role, is_active on public.users
for each row execute function public.enforce_last_active_director();

create trigger users_prevent_last_active_director_delete
before delete on public.users
for each row execute function public.enforce_last_active_director();

create trigger approval_actions_immutable_update
before update on public.approval_actions
for each row execute function public.prevent_immutable_change();

create trigger approval_actions_immutable_delete
before delete on public.approval_actions
for each row execute function public.prevent_immutable_change();

create trigger employee_roster_actions_immutable_update
before update on public.employee_roster_actions
for each row execute function public.prevent_immutable_change();

create trigger employee_roster_actions_immutable_delete
before delete on public.employee_roster_actions
for each row execute function public.prevent_immutable_change();

insert into public.departments (code, name) values
  ('doctors', 'Doctors'),
  ('nursing', 'Dental Assistants'),
  ('radiology', 'Radiology'),
  ('sterilization', 'Sterilization'),
  ('laboratory', 'Dental Laboratory'),
  ('reception', 'Reception');

insert into public.leave_types (
  code,
  name,
  timing_mode,
  duration_minutes,
  time_anchor,
  display_order
) values
  ('full_day', 'Full-day leave', 'full_day', null, 'none', 10),
  (
    'one_hour_start_of_shift',
    'One-Hour Permission - Start of Shift',
    'timed',
    60,
    'start_of_shift',
    20
  ),
  (
    'one_hour_end_of_shift',
    'One-Hour Permission - End of Shift',
    'timed',
    60,
    'end_of_shift',
    30
  ),
  (
    'two_hour_start_of_shift',
    'Two-Hour Permission - Start of Shift',
    'timed',
    120,
    'start_of_shift',
    40
  ),
  (
    'two_hour_end_of_shift',
    'Two-Hour Permission - End of Shift',
    'timed',
    120,
    'end_of_shift',
    50
  );

insert into public.leave_categories (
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

insert into public.calendar_preferences (
  id,
  clinic_name,
  week_starts_on,
  highlight_friday,
  count_pending_toward_limits,
  compact_events
) values (1, 'Demo Dental Workspace', 6, true, true, false);

insert into public.workflow_preferences (id, approval_mode)
values (1, 'supervisor_then_director');

insert into public.department_limits (
  department_code,
  max_away_per_day,
  warning_at,
  color,
  staff_count
) values
  ('doctors', 2, 1, '#4f46e5', 8),
  ('nursing', 3, 2, '#059669', 4),
  ('radiology', 1, 1, '#7c3aed', 2),
  ('sterilization', 1, 1, '#d97706', 2),
  ('laboratory', 1, 1, '#0891b2', 2),
  ('reception', 2, 1, '#db2777', 3);

insert into public.employees (
  id,
  display_name,
  email,
  department_code
) values
  ('doctor:sample_alpha', 'Dr. Sample Alpha', 'doctor.alpha@example.test', 'doctors'),
  ('doctor:sample_bravo', 'Dr. Sample Bravo', 'doctor.bravo@example.test', 'doctors'),
  ('doctor:sample_charlie', 'Dr. Sample Charlie', 'doctor.charlie@example.test', 'doctors'),
  ('doctor:sample_delta', 'Dr. Sample Delta', 'doctor.delta@example.test', 'doctors'),
  ('doctor:sample_echo', 'Dr. Sample Echo', 'doctor.echo@example.test', 'doctors'),
  ('doctor:sample_foxtrot', 'Dr. Sample Foxtrot', 'doctor.foxtrot@example.test', 'doctors'),
  ('doctor:sample_golf', 'Dr. Sample Golf', 'doctor.golf@example.test', 'doctors'),
  ('doctor:sample_hotel', 'Dr. Sample Hotel', 'doctor.hotel@example.test', 'doctors'),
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

insert into public.doctors (
  code,
  display_name,
  specialty,
  alternating_week_anchor,
  source_note,
  employee_id
) values
  ('sample_alpha', 'Dr. Sample Alpha', 'General Dentistry', null, 'Synthetic placeholder record for testing.', 'doctor:sample_alpha'),
  ('sample_bravo', 'Dr. Sample Bravo', 'Orthodontics', null, 'Synthetic placeholder record for testing.', 'doctor:sample_bravo'),
  ('sample_charlie', 'Dr. Sample Charlie', 'Pediatric Dentistry', null, 'Synthetic placeholder record for testing.', 'doctor:sample_charlie'),
  ('sample_delta', 'Dr. Sample Delta', 'Prosthodontics', null, 'Synthetic placeholder record for testing.', 'doctor:sample_delta'),
  ('sample_echo', 'Dr. Sample Echo', 'Endodontics', '2026-07-04', 'Synthetic alternating-week placeholder record for testing.', 'doctor:sample_echo'),
  ('sample_foxtrot', 'Dr. Sample Foxtrot', 'Periodontics', null, 'Synthetic placeholder record for testing.', 'doctor:sample_foxtrot'),
  ('sample_golf', 'Dr. Sample Golf', 'Oral Surgery', null, 'Synthetic placeholder record for testing.', 'doctor:sample_golf'),
  ('sample_hotel', 'Dr. Sample Hotel', 'General Dentistry', null, 'Synthetic placeholder record for testing.', 'doctor:sample_hotel');

insert into public.doctor_aliases (normalized_alias, doctor_code) values
  ('sample alpha', 'sample_alpha'),
  ('dr sample alpha', 'sample_alpha'),
  ('doctor alpha', 'sample_alpha'),
  ('sample alfa', 'sample_alpha'),
  ('sample bravo', 'sample_bravo'),
  ('dr sample bravo', 'sample_bravo'),
  ('doctor bravo', 'sample_bravo'),
  ('sample charlie', 'sample_charlie'),
  ('dr sample charlie', 'sample_charlie'),
  ('doctor charlie', 'sample_charlie'),
  ('sample delta', 'sample_delta'),
  ('dr sample delta', 'sample_delta'),
  ('doctor delta', 'sample_delta'),
  ('sample echo', 'sample_echo'),
  ('dr sample echo', 'sample_echo'),
  ('doctor echo', 'sample_echo'),
  ('sample foxtrot', 'sample_foxtrot'),
  ('dr sample foxtrot', 'sample_foxtrot'),
  ('doctor foxtrot', 'sample_foxtrot'),
  ('sample golf', 'sample_golf'),
  ('dr sample golf', 'sample_golf'),
  ('doctor golf', 'sample_golf'),
  ('sample hotel', 'sample_hotel'),
  ('dr sample hotel', 'sample_hotel'),
  ('doctor hotel', 'sample_hotel');

insert into public.employee_aliases (employee_id, alias, normalized_alias)
select id, display_name, lower(btrim(display_name))
from public.employees;

insert into public.employee_aliases (employee_id, alias, normalized_alias)
select doctor.employee_id, alias.normalized_alias, alias.normalized_alias
from public.doctor_aliases alias
join public.doctors doctor on doctor.code = alias.doctor_code
on conflict (employee_id, normalized_alias) do nothing;

insert into public.doctor_schedule_entries (
  doctor_code,
  weekday,
  clinics,
  time_label,
  recurrence
) values
  ('sample_alpha', 6, 'Room 1', '09:00-17:00', 'weekly'),
  ('sample_alpha', 1, 'Room 1', '09:00-17:00', 'weekly'),
  ('sample_alpha', 3, 'Room 1', '09:00-17:00', 'weekly'),
  ('sample_bravo', 0, 'Room 2', '10:00-18:00', 'weekly'),
  ('sample_bravo', 2, 'Room 2', '10:00-18:00', 'weekly'),
  ('sample_bravo', 4, 'Room 2', '10:00-18:00', 'weekly'),
  ('sample_charlie', 6, 'Room 3', '08:00-16:00', 'weekly'),
  ('sample_charlie', 0, 'Room 3', '08:00-16:00', 'weekly'),
  ('sample_delta', 1, 'Room 4', '12:00-20:00', 'weekly'),
  ('sample_delta', 3, 'Room 4', '12:00-20:00', 'weekly'),
  ('sample_echo', 2, 'Room 5', '09:00-17:00', 'alternating'),
  ('sample_echo', 4, 'Room 5', '09:00-17:00', 'alternating'),
  ('sample_foxtrot', 6, 'Room 6', '10:00-18:00', 'weekly'),
  ('sample_foxtrot', 4, 'Room 6', '10:00-18:00', 'weekly'),
  ('sample_golf', 0, 'Room 7', '11:00-19:00', 'weekly'),
  ('sample_golf', 3, 'Room 7', '11:00-19:00', 'weekly'),
  ('sample_hotel', 1, 'Room 8', '08:00-16:00', 'weekly'),
  ('sample_hotel', 2, 'Room 8', '08:00-16:00', 'weekly');

-- Lock every domain table behind server routes. The Postgres connection role
-- used by the application owns/bypasses these policies; anon/authenticated API
-- clients have no policies and therefore cannot read private request details.
alter table public.departments enable row level security;
alter table public.leave_types enable row level security;
alter table public.leave_categories enable row level security;
alter table public.calendar_preferences enable row level security;
alter table public.department_limits enable row level security;
alter table public.users enable row level security;
alter table public.auth_sessions enable row level security;
alter table public.auth_login_throttles enable row level security;
alter table public.workflow_preferences enable row level security;
alter table public.employees enable row level security;
alter table public.employee_aliases enable row level security;
alter table public.doctors enable row level security;
alter table public.doctor_aliases enable row level security;
alter table public.doctor_schedule_entries enable row level security;
alter table public.leave_requests enable row level security;
alter table public.leave_request_status_history enable row level security;
alter table public.approval_actions enable row level security;
alter table public.employee_roster_actions enable row level security;

-- Trigger helpers are internal implementation details, not browser-callable
-- RPCs. Revoking PUBLIC also covers Supabase's anon/authenticated roles.
revoke all on function public.set_updated_at() from public;
revoke all on function public.prevent_immutable_change() from public;
revoke all on function public.audit_initial_leave_status() from public;
revoke all on function public.enforce_last_active_director() from public;
