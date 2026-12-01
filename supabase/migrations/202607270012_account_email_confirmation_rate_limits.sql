-- Forward-only follow-up: 202607270009 is already deployed. Keep confirmation
-- guesses on a separate budget so requesting a legitimate verification email
-- does not consume the confirmation allowance.

create table public.auth_email_change_confirmation_rate_limits (
  user_id text primary key references public.users(id) on delete cascade,
  attempt_count integer not null check (attempt_count >= 0),
  window_started_at timestamptz not null,
  blocked_until timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.auth_email_change_confirmation_rate_limits
enable row level security;
