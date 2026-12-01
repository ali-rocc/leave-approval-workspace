-- Slash dates are interpreted using the response sheet's configured display order.
-- Preserve existing sources; day-first sheets must explicitly select DMY.
alter table public.intake_sources
  add column date_order text not null default 'MDY'
  check (date_order in ('MDY', 'DMY'));
