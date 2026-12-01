-- Queue organization is separate from approval status, dates and balances.
-- The pilot UI and all queries are gated to the isolated test application.
create table public.request_review_holds (
  request_id text primary key references public.leave_requests(id),
  approval_cycle integer not null check (approval_cycle >= 1),
  actor_user_id text not null references public.users(id),
  note text not null default '' check (length(note) <= 2000),
  created_at timestamptz not null default now()
);

create table public.request_review_events (
  id uuid primary key default gen_random_uuid(),
  request_id text not null references public.leave_requests(id),
  approval_cycle integer not null check (approval_cycle >= 1),
  actor_user_id text not null references public.users(id),
  action text not null check (action in ('review_later', 'restore_review')),
  note text not null default '' check (length(note) <= 2000),
  created_at timestamptz not null default now()
);
create index request_review_events_request_idx
  on public.request_review_events (request_id, created_at);

create function public.protect_request_review_events() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'Request review history is immutable';
end;
$$;
create trigger request_review_events_immutable
  before update or delete on public.request_review_events
  for each row execute function public.protect_request_review_events();

alter table public.request_review_holds enable row level security;
alter table public.request_review_events enable row level security;
revoke all on public.request_review_holds, public.request_review_events
  from public, anon, authenticated;
grant select, insert, update, delete on public.request_review_holds to service_role;
grant select, insert on public.request_review_events to service_role;
revoke all on function public.protect_request_review_events() from public, anon, authenticated;
