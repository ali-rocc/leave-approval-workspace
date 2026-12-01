-- Google Sheets Trigger returns cell values, without a physical row identity.
-- Keep existing row receipts intact and give trigger sources a separate identity.
alter table public.intake_sources
  add column intake_mode text not null default 'rows'
  check (intake_mode in ('rows', 'trigger'));

alter table public.intake_submissions
  alter column row_number drop not null,
  add column trigger_key text check (trigger_key ~ '^[a-f0-9]{64}$'),
  add constraint intake_submission_identity_check check (
    (row_number is not null and trigger_key is null)
    or (row_number is null and trigger_key is not null)
  ),
  add constraint intake_submission_trigger_unique unique (source_id, trigger_key);

create or replace function public.protect_intake_history() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_table_name = 'intake_submission_events' then
    raise exception 'Submission history is immutable';
  end if;
  if new.id is distinct from old.id or new.source_id is distinct from old.source_id
    or new.row_number is distinct from old.row_number
    or new.trigger_key is distinct from old.trigger_key
    or new.original_values is distinct from old.original_values
    or new.original_hash is distinct from old.original_hash
    or new.created_at is distinct from old.created_at then
    raise exception 'Original submission identity and values are immutable';
  end if;
  return new;
end;
$$;
