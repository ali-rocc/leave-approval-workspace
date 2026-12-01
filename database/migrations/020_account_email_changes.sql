create table auth_email_change_requests (
  id text primary key not null,
  user_id text not null references users(id) on delete cascade,
  old_email text not null,
  new_email text not null,
  token_hash text not null unique,
  expires_at text not null,
  confirmed_at text,
  cancelled_at text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint auth_email_change_requests_old_email_normalized
    check (old_email = lower(trim(old_email)) and trim(old_email) <> ''),
  constraint auth_email_change_requests_new_email_normalized
    check (new_email = lower(trim(new_email)) and trim(new_email) <> ''),
  constraint auth_email_change_requests_different
    check (old_email <> new_email),
  constraint auth_email_change_requests_token_hash_format check (
    length(token_hash) = 64 and token_hash not glob '*[^a-f0-9]*'
  ),
  constraint auth_email_change_requests_terminal_state check (
    confirmed_at is null or cancelled_at is null
  )
) strict;

create unique index auth_email_change_requests_one_pending_user
  on auth_email_change_requests (user_id)
  where confirmed_at is null and cancelled_at is null;

create index auth_email_change_requests_expiry_idx
  on auth_email_change_requests (expires_at)
  where confirmed_at is null and cancelled_at is null;

create table auth_email_change_events (
  id text primary key not null,
  request_id text not null
    references auth_email_change_requests(id) on delete restrict,
  user_id text not null references users(id) on delete restrict,
  event_type text not null
    check (event_type in ('requested', 'confirmed', 'cancelled', 'expired')),
  old_email text not null,
  new_email text not null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint auth_email_change_events_old_email_normalized
    check (old_email = lower(trim(old_email)) and trim(old_email) <> ''),
  constraint auth_email_change_events_new_email_normalized
    check (new_email = lower(trim(new_email)) and trim(new_email) <> '')
) strict;

create index auth_email_change_events_user_idx
  on auth_email_change_events (user_id, created_at desc);

create trigger auth_email_change_events_prevent_update
before update on auth_email_change_events
begin
  select raise(abort, 'Account email-change events are immutable');
end;

create trigger auth_email_change_events_prevent_delete
before delete on auth_email_change_events
begin
  select raise(abort, 'Account email-change events are immutable');
end;

create table auth_email_change_rate_limits (
  user_id text primary key not null references users(id) on delete cascade,
  attempt_count integer not null check (attempt_count >= 0),
  window_started_at text not null,
  blocked_until text,
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) strict;

create trigger auth_email_change_requests_set_updated_at
after update on auth_email_change_requests
for each row
when new.updated_at = old.updated_at
begin
  update auth_email_change_requests
  set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where id = new.id;
end;

create trigger users_cancel_pending_email_changes_after_security_change
after update of password_hash, password_salt, role, is_active on users
for each row
when old.password_hash <> new.password_hash
  or old.password_salt <> new.password_salt
  or old.role <> new.role
  or old.is_active <> new.is_active
begin
  insert into auth_email_change_events (
    id, request_id, user_id, event_type, old_email, new_email, created_at
  )
  select
    lower(hex(randomblob(16))), id, user_id, 'cancelled', old_email,
    new_email, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  from auth_email_change_requests
  where user_id = new.id and confirmed_at is null and cancelled_at is null;

  update auth_email_change_requests
  set cancelled_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where user_id = new.id and confirmed_at is null and cancelled_at is null;
end;
