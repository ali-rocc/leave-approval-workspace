-- Bereavement is a canonical leave-history category. It intentionally has no
-- annual-leave entitlement or ledger semantics.
insert into public.leave_categories (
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
  true,
  45
)
on conflict (code) do update
set name = excluded.name,
  color = excluded.color,
  max_away_per_day = excluded.max_away_per_day,
  max_days_per_request = excluded.max_days_per_request,
  is_active = excluded.is_active,
  display_order = excluded.display_order,
  updated_at = now();
