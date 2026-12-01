create table users (
  id text primary key not null,
  email text not null collate nocase unique,
  display_name text not null,
  role text not null check (role in ('viewer', 'manager', 'director')),
  password_hash text not null,
  password_salt text not null,
  must_change_password integer not null default 1
    check (must_change_password in (0, 1)),
  is_active integer not null default 1 check (is_active in (0, 1)),
  password_changed_at text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint users_email_not_blank check (trim(email) <> ''),
  constraint users_email_normalized check (email = lower(trim(email))),
  constraint users_display_name_not_blank check (trim(display_name) <> ''),
  constraint users_password_hash_not_blank check (trim(password_hash) <> ''),
  constraint users_password_salt_not_blank check (trim(password_salt) <> '')
) strict;

create table auth_sessions (
  id text primary key not null,
  token_hash text not null unique,
  user_id text not null references users(id) on delete cascade,
  expires_at text not null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  revoked_at text,
  constraint auth_sessions_token_hash_format check (
    length(token_hash) = 64 and token_hash not glob '*[^a-f0-9]*'
  )
) strict;

create table auth_login_throttles (
  key_hash text primary key not null,
  failed_attempts integer not null check (failed_attempts >= 0),
  window_started_at text not null,
  blocked_until text,
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint auth_login_throttles_key_hash_format check (
    length(key_hash) = 64 and key_hash not glob '*[^a-f0-9]*'
  )
) strict;

create index auth_sessions_user_idx
  on auth_sessions (user_id, expires_at desc);
create index auth_sessions_expiry_idx
  on auth_sessions (expires_at)
  where revoked_at is null;
create index users_role_active_idx on users (role, is_active);

create trigger users_set_updated_at
after update on users
for each row
when new.updated_at = old.updated_at
begin
  update users
  set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where id = new.id;
end;

create trigger users_prevent_last_active_director_update
before update of role, is_active on users
for each row
when old.role = 'director'
  and old.is_active = 1
  and (new.role <> 'director' or new.is_active = 0)
  and (
    select count(*) from users
    where role = 'director' and is_active = 1
  ) = 1
begin
  select raise(abort, 'last_active_director');
end;

create trigger users_prevent_last_active_director_delete
before delete on users
for each row
when old.role = 'director'
  and old.is_active = 1
  and (
    select count(*) from users
    where role = 'director' and is_active = 1
  ) = 1
begin
  select raise(abort, 'last_active_director');
end;
