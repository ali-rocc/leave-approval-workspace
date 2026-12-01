create table public.auth_email_change_requests (
  id uuid primary key default gen_random_uuid(),
  user_id text not null references public.users(id) on delete cascade,
  old_email text not null,
  new_email text not null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  confirmed_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint auth_email_change_requests_old_email_normalized
    check (old_email = lower(btrim(old_email)) and btrim(old_email) <> ''),
  constraint auth_email_change_requests_new_email_normalized
    check (new_email = lower(btrim(new_email)) and btrim(new_email) <> ''),
  constraint auth_email_change_requests_different
    check (old_email <> new_email),
  constraint auth_email_change_requests_token_hash_format
    check (token_hash ~ '^[a-f0-9]{64}$'),
  constraint auth_email_change_requests_terminal_state
    check (confirmed_at is null or cancelled_at is null)
);

create unique index auth_email_change_requests_one_pending_user
  on public.auth_email_change_requests (user_id)
  where confirmed_at is null and cancelled_at is null;

create index auth_email_change_requests_expiry_idx
  on public.auth_email_change_requests (expires_at)
  where confirmed_at is null and cancelled_at is null;

create table public.auth_email_change_events (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null
    references public.auth_email_change_requests(id) on delete restrict,
  user_id text not null references public.users(id) on delete restrict,
  event_type text not null
    check (event_type in ('requested', 'confirmed', 'cancelled', 'expired')),
  old_email text not null,
  new_email text not null,
  created_at timestamptz not null default now(),
  constraint auth_email_change_events_old_email_normalized
    check (old_email = lower(btrim(old_email)) and btrim(old_email) <> ''),
  constraint auth_email_change_events_new_email_normalized
    check (new_email = lower(btrim(new_email)) and btrim(new_email) <> '')
);

create index auth_email_change_events_user_idx
  on public.auth_email_change_events (user_id, created_at desc);

create table public.auth_email_change_rate_limits (
  user_id text primary key references public.users(id) on delete cascade,
  attempt_count integer not null check (attempt_count >= 0),
  window_started_at timestamptz not null,
  blocked_until timestamptz,
  updated_at timestamptz not null default now()
);

create trigger auth_email_change_requests_set_updated_at
before update on public.auth_email_change_requests
for each row execute function public.set_updated_at();

create or replace function public.prevent_auth_email_change_event_mutation()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  raise exception 'Account email-change events are immutable';
end;
$$;

create trigger auth_email_change_events_prevent_update
before update on public.auth_email_change_events
for each row execute function public.prevent_auth_email_change_event_mutation();

create trigger auth_email_change_events_prevent_delete
before delete on public.auth_email_change_events
for each row execute function public.prevent_auth_email_change_event_mutation();

alter table public.auth_email_change_requests enable row level security;
alter table public.auth_email_change_events enable row level security;
alter table public.auth_email_change_rate_limits enable row level security;

comment on column public.auth_email_change_requests.token_hash is
  'SHA-256 hash of the opaque confirmation token. The raw token is never persisted.';

create or replace function public.cancel_pending_email_changes_after_security_change()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if old.password_hash is distinct from new.password_hash
    or old.password_salt is distinct from new.password_salt
    or old.role is distinct from new.role
    or old.is_active is distinct from new.is_active then
    insert into public.auth_email_change_events (
      request_id, user_id, event_type, old_email, new_email, created_at
    )
    select id, user_id, 'cancelled', old_email, new_email, now()
    from public.auth_email_change_requests
    where user_id = new.id and confirmed_at is null and cancelled_at is null;

    update public.auth_email_change_requests
    set cancelled_at = now()
    where user_id = new.id and confirmed_at is null and cancelled_at is null;
  end if;
  return new;
end;
$$;

create trigger users_cancel_pending_email_changes_after_security_change
after update of password_hash, password_salt, role, is_active on public.users
for each row
execute function public.cancel_pending_email_changes_after_security_change();
