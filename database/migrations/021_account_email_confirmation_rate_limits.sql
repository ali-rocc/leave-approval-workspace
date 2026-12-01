create table auth_email_change_confirmation_rate_limits (
  user_id text primary key not null references users(id) on delete cascade,
  attempt_count integer not null check (attempt_count >= 0),
  window_started_at text not null,
  blocked_until text,
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) strict;
