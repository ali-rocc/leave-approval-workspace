-- Align selectable leave categories with the canonical Google Form options.
-- Legacy codes stay in place for historical request foreign keys, but are no
-- longer selectable for new leave requests. 
insert into public.leave_categories (
  code,
  name,
  color,
  max_away_per_day,
  max_days_per_request,
  is_active,
  display_order
) values
  ('sick_leave', 'Sick Leave', '#e11d48', 3, 30, true, 10),
  ('annual_leave', 'Annual Leave', '#2563eb', 3, 30, true, 20),
  ('emergency_leave', 'Emergency Leave', '#ea580c', 2, 7, true, 30),
  ('scientific_leave', 'Scientific Leave', '#0891b2', 2, 30, true, 40),
  ('maternity_leave', 'Maternity Leave', '#db2777', 2, 30, true, 50),
  ('bereavement_leave', 'Bereavement Leave', '#475569', 2, 30, true, 60),
  ('unpaid_leave', 'Unpaid Leave', '#7c3aed', 2, 30, true, 70),
  ('marriage_leave', 'Marriage Leave', '#059669', 2, 30, true, 80)
on conflict (code) do update
set name = excluded.name,
  color = excluded.color,
  max_away_per_day = excluded.max_away_per_day,
  max_days_per_request = excluded.max_days_per_request,
  is_active = excluded.is_active,
  display_order = excluded.display_order,
  updated_at = now();

update public.leave_categories
set is_active = false,
  display_order = case code
    when 'permission' then 900
    when 'other' then 910
  end,
  updated_at = now()
where code in ('permission', 'other');

-- Excuses are a separate request kind and remain active, after leave options.
update public.leave_categories
set display_order = 90,
  updated_at = now()
where code = 'excuse';
