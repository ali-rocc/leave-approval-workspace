-- Align selectable leave categories with the canonical Google Form options.
-- Legacy codes stay in place for historical request foreign keys, but are no
-- longer selectable for new leave requests.
insert or ignore into leave_categories (
  code,
  name,
  color,
  max_away_per_day,
  max_days_per_request,
  is_active,
  display_order
) values
  ('scientific_leave', 'Scientific Leave', '#0891b2', 2, 30, 1, 40),
  ('maternity_leave', 'Maternity Leave', '#db2777', 2, 30, 1, 50),
  ('marriage_leave', 'Marriage Leave', '#059669', 2, 30, 1, 80);

update leave_categories
set name = case code
    when 'sick_leave' then 'Sick Leave'
    when 'annual_leave' then 'Annual Leave'
    when 'emergency_leave' then 'Emergency Leave'
    when 'scientific_leave' then 'Scientific Leave'
    when 'maternity_leave' then 'Maternity Leave'
    when 'bereavement_leave' then 'Bereavement Leave'
    when 'unpaid_leave' then 'Unpaid Leave'
    when 'marriage_leave' then 'Marriage Leave'
  end,
  color = case code
    when 'sick_leave' then '#e11d48'
    when 'annual_leave' then '#2563eb'
    when 'emergency_leave' then '#ea580c'
    when 'scientific_leave' then '#0891b2'
    when 'maternity_leave' then '#db2777'
    when 'bereavement_leave' then '#475569'
    when 'unpaid_leave' then '#7c3aed'
    when 'marriage_leave' then '#059669'
  end,
  max_away_per_day = case
    when code in ('annual_leave', 'sick_leave') then 3
    else 2
  end,
  max_days_per_request = case code
    when 'emergency_leave' then 7
    else 30
  end,
  is_active = 1,
  display_order = case code
    when 'sick_leave' then 10
    when 'annual_leave' then 20
    when 'emergency_leave' then 30
    when 'scientific_leave' then 40
    when 'maternity_leave' then 50
    when 'bereavement_leave' then 60
    when 'unpaid_leave' then 70
    when 'marriage_leave' then 80
  end
where code in (
  'sick_leave',
  'annual_leave',
  'emergency_leave',
  'scientific_leave',
  'maternity_leave',
  'bereavement_leave',
  'unpaid_leave',
  'marriage_leave'
);

update leave_categories
set is_active = 0,
  display_order = case code
    when 'permission' then 900
    when 'other' then 910
  end
where code in ('permission', 'other');

-- Excuses are a separate request kind and remain active, after leave options.
update leave_categories
set display_order = 90
where code = 'excuse';
