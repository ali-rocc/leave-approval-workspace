-- Add a non-clinical roster group without exposing private employee data in
-- source control. The one-time roster importer updates the final staff count.

insert into public.departments (code, name, is_active)
values ('administration', 'Administration', true)
on conflict (code) do update set
  name = excluded.name,
  is_active = true;

insert into public.department_limits (
  department_code,
  max_away_per_day,
  warning_at,
  color,
  staff_count
) values ('administration', 2, 1, '#475569', 0)
on conflict (department_code) do update set
  color = excluded.color;
