-- Bereavement is a canonical leave-history category. It intentionally has no
-- annual-leave entitlement or ledger semantics.
insert or ignore into leave_categories (
  code,
  name,
  color,
  max_away_per_day,
  max_days_per_request,
  is_active,
  display_order
) values (
  'bereavement_leave',
  'Bereavement Leave',
  '#475569',
  2,
  30,
  1,
  45
);

update leave_categories
set name = 'Bereavement Leave',
  color = '#475569',
  max_away_per_day = 2,
  max_days_per_request = 30,
  is_active = 1,
  display_order = 45
where code = 'bereavement_leave';
