-- Keep placeholder aliases aligned with the Saturday-through-Thursday workweek.

insert into doctor_aliases (normalized_alias, doctor_code) values
  ('dr alpha', 'sample_alpha'),
  ('alpha dentist', 'sample_alpha')
on conflict (normalized_alias) do update set
  doctor_code = excluded.doctor_code;

delete from doctor_schedule_entries
where weekday = 5;

update doctors
set source_note = case
  when alternating_week_anchor is null
    then 'Synthetic placeholder record for testing; Friday is excluded.'
  else 'Synthetic alternating-week placeholder record for testing; Friday is excluded.'
end;
