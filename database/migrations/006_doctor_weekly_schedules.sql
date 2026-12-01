create table doctors (
  code text primary key not null,
  display_name text not null collate nocase unique,
  specialty text not null,
  alternating_week_anchor text,
  source_note text not null default '',
  is_active integer not null default 1 check (is_active in (0, 1)),
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint doctors_code_format check (
    length(code) between 1 and 64
    and code not glob '*[^a-z0-9_]*'
    and code not glob '_*'
    and code not glob '*_'
    and instr(code, '__') = 0
  ),
  constraint doctors_display_name_not_blank check (trim(display_name) <> ''),
  constraint doctors_specialty_not_blank check (trim(specialty) <> ''),
  constraint doctors_alternating_anchor_format check (
    alternating_week_anchor is null
    or (
      length(alternating_week_anchor) = 10
      and strftime('%Y-%m-%d', alternating_week_anchor, '+0 days') = alternating_week_anchor
    )
  )
) strict;

create table doctor_aliases (
  normalized_alias text primary key not null collate nocase,
  doctor_code text not null references doctors(code) on delete cascade,
  constraint doctor_aliases_not_blank check (trim(normalized_alias) <> '')
) strict;

create table doctor_schedule_entries (
  id integer primary key,
  doctor_code text not null references doctors(code) on delete cascade,
  weekday integer not null check (weekday between 0 and 6),
  clinics text not null,
  time_label text,
  recurrence text not null default 'weekly'
    check (recurrence in ('weekly', 'alternating')),
  constraint doctor_schedule_clinics_not_blank check (trim(clinics) <> ''),
  constraint doctor_schedule_time_label_not_blank check (
    time_label is null or trim(time_label) <> ''
  ),
  constraint doctor_schedule_unique_day unique (doctor_code, weekday)
) strict;

create index doctor_aliases_doctor_idx on doctor_aliases (doctor_code);
create index doctor_schedule_entries_doctor_idx
  on doctor_schedule_entries (doctor_code, weekday);

create trigger doctors_set_updated_at
after update on doctors
for each row
when new.updated_at = old.updated_at
begin
  update doctors
  set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where code = new.code;
end;

insert into doctors (
  code, display_name, specialty, alternating_week_anchor, source_note
) values
  ('sample_alpha', 'Dr. Sample Alpha', 'General Dentistry', null, 'Synthetic placeholder record for testing.'),
  ('sample_bravo', 'Dr. Sample Bravo', 'Orthodontics', null, 'Synthetic placeholder record for testing.'),
  ('sample_charlie', 'Dr. Sample Charlie', 'Pediatric Dentistry', null, 'Synthetic placeholder record for testing.'),
  ('sample_delta', 'Dr. Sample Delta', 'Prosthodontics', null, 'Synthetic placeholder record for testing.'),
  ('sample_echo', 'Dr. Sample Echo', 'Endodontics', '2026-07-04', 'Synthetic alternating-week placeholder record for testing.'),
  ('sample_foxtrot', 'Dr. Sample Foxtrot', 'Periodontics', null, 'Synthetic placeholder record for testing.'),
  ('sample_golf', 'Dr. Sample Golf', 'Oral Surgery', null, 'Synthetic placeholder record for testing.'),
  ('sample_hotel', 'Dr. Sample Hotel', 'General Dentistry', null, 'Synthetic placeholder record for testing.');

insert into doctor_aliases (normalized_alias, doctor_code) values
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

insert into doctor_schedule_entries (
  doctor_code, weekday, clinics, time_label, recurrence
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
