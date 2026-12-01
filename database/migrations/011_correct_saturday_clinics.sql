-- Keep the placeholder Saturday schedule examples aligned with the seed data.

update doctor_schedule_entries
set clinics = 'Room 1'
where doctor_code = 'sample_alpha' and weekday = 6;

update doctor_schedule_entries
set clinics = 'Room 3'
where doctor_code = 'sample_charlie' and weekday = 6;
