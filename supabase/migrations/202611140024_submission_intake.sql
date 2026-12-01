-- Durable form receipts are separate from validated approval requests.
create table public.intake_sources (
  id text primary key,
  name text not null,
  spreadsheet_id text not null,
  worksheet_id text not null,
  source_kind text not null check (source_kind in ('unified', 'leave', 'excuse')),
  header_row integer not null default 1 check (header_row >= 1),
  first_row integer not null check (first_row > header_row),
  next_row integer not null check (next_row >= first_row),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (spreadsheet_id, worksheet_id)
);

create table public.intake_submissions (
  id uuid primary key default gen_random_uuid(),
  source_id text not null references public.intake_sources(id),
  row_number integer not null check (row_number >= 2),
  original_values jsonb not null check (jsonb_typeof(original_values) = 'object'),
  original_hash text not null,
  current_values jsonb not null check (jsonb_typeof(current_values) = 'object'),
  state text not null default 'received' check (state in ('received', 'retry_pending', 'needs_attention', 'processed', 'dismissed')),
  request_kind text check (request_kind in ('leave', 'excuse')),
  category text check (category in ('applicant', 'configuration', 'technical')),
  issues jsonb not null default '[]'::jsonb check (jsonb_typeof(issues) = 'array'),
  assigned_supervisor_id text references public.users(id) on delete set null,
  employee_id text references public.employees(id) on delete set null,
  applicant_email text,
  email_confirmed boolean not null default false,
  request_id text unique references public.leave_requests(id),
  attempts integer not null default 0 check (attempts >= 0),
  version integer not null default 1 check (version >= 1),
  next_attempt_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source_id, row_number),
  check ((state = 'processed') = (request_id is not null))
);
create index intake_submissions_work_idx on public.intake_submissions (next_attempt_at, created_at)
  where state in ('received', 'retry_pending');
create index intake_submissions_scope_idx on public.intake_submissions (assigned_supervisor_id, state, created_at desc);

create table public.intake_submission_events (
  id bigint generated always as identity primary key,
  submission_id uuid not null references public.intake_submissions(id),
  action text not null,
  actor_user_id text references public.users(id),
  actor_name text not null,
  note text,
  changes jsonb not null default '{}'::jsonb,
  issues jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create index intake_submission_events_history_idx on public.intake_submission_events (submission_id, id);

create function public.protect_intake_history() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_table_name = 'intake_submission_events' then
    raise exception 'Submission history is immutable';
  end if;
  if new.id is distinct from old.id or new.source_id is distinct from old.source_id
    or new.row_number is distinct from old.row_number
    or new.original_values is distinct from old.original_values
    or new.original_hash is distinct from old.original_hash
    or new.created_at is distinct from old.created_at then
    raise exception 'Original submission identity and values are immutable';
  end if;
  return new;
end;
$$;
create trigger intake_submission_original_immutable before update on public.intake_submissions
  for each row execute function public.protect_intake_history();
create trigger intake_submission_events_immutable before update or delete on public.intake_submission_events
  for each row execute function public.protect_intake_history();

alter table public.intake_sources enable row level security;
alter table public.intake_submissions enable row level security;
alter table public.intake_submission_events enable row level security;
revoke all on public.intake_sources, public.intake_submissions, public.intake_submission_events from anon, authenticated;
grant all on public.intake_sources, public.intake_submissions, public.intake_submission_events to service_role;
grant usage, select on sequence public.intake_submission_events_id_seq to service_role;
revoke all on function public.protect_intake_history() from public, anon, authenticated;

alter table public.notification_outbox
  add column intake_submission_id uuid references public.intake_submissions(id),
  add column intake_version integer;

-- Preserve the exact existing request/account/birthday constraints.
do $$
declare old_check text;
begin
  select pg_get_constraintdef(oid) into strict old_check from pg_constraint
    where conrelid = 'public.notification_outbox'::regclass and conname = 'notification_outbox_event_type_check';
  alter table public.notification_outbox drop constraint notification_outbox_event_type_check;
  execute 'alter table public.notification_outbox add constraint notification_outbox_event_type_check check ('
    || substring(old_check from 7) || ' or event_type in (''submission_staff_issue'', ''submission_applicant_issue''))';
  select pg_get_constraintdef(oid) into strict old_check from pg_constraint
    where conrelid = 'public.notification_outbox'::regclass and conname = 'notification_outbox_subject_check';
  alter table public.notification_outbox drop constraint notification_outbox_subject_check;
  execute 'alter table public.notification_outbox add constraint notification_outbox_subject_check check ('
    || '(intake_submission_id is null and intake_version is null and ' || substring(old_check from 7) || ') or ('
    || 'intake_submission_id is not null and intake_version >= 1 and leave_request_id is null '
    || 'and approval_cycle is null and request_version is null and email_change_request_id is null '
    || 'and approval_action_id is null and birthday_employee_id is null and birthday_year is null '
    || 'and event_type in (''submission_staff_issue'', ''submission_applicant_issue'')))';
end;
$$;
create index notification_outbox_intake_idx on public.notification_outbox (intake_submission_id, created_at);

alter function public.notification_is_current(public.notification_outbox) rename to notification_is_current_before_intake;
create function public.notification_is_current(p_job public.notification_outbox) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select case when p_job.intake_submission_id is null then public.notification_is_current_before_intake(p_job)
  else exists (
    select 1 from public.intake_submissions s
    where s.id = p_job.intake_submission_id and s.state = 'needs_attention'
      and s.version = p_job.intake_version
      and (
        (p_job.event_type = 'submission_applicant_issue' and s.category = 'applicant'
          and s.applicant_email = p_job.recipient_email and p_job.recipient_user_id is null)
        or (p_job.event_type = 'submission_staff_issue' and exists (
          select 1 from public.users u where u.id = p_job.recipient_user_id
            and u.is_active and lower(u.email) = p_job.recipient_email
            and (u.role in ('hr_manager', 'director') or (u.role = 'manager' and u.id = s.assigned_supervisor_id))
        ))
      )
  ) end;
$$;

-- Old application releases must never claim an intake-specific notification.
do $$
declare definition text;
begin
  select pg_get_functiondef('public.claim_email_notification_jobs(integer,text,integer)'::regprocedure) into definition;
  if position('and public.notification_is_current(job)' in definition) = 0 then
    raise exception 'Unexpected legacy notification claim function; inspect before migrating';
  end if;
  definition := replace(definition, 'and public.notification_is_current(job)',
    'and job.intake_submission_id is null and public.notification_is_current(job)');
  execute definition;
end;
$$;

create function public.claim_intake_notification_jobs(p_limit integer, p_worker_id text, p_lease_seconds integer default 300)
returns setof public.notification_outbox
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_limit < 1 or p_limit > 25 or length(trim(p_worker_id)) not between 1 and 100
    or p_lease_seconds not between 30 and 1800 then raise exception 'Invalid delivery lease'; end if;
  update public.notification_outbox job set
    status = case when attempts >= max_attempts then 'failed' else 'cancelled' end,
    last_error = case when attempts >= max_attempts then 'Maximum delivery attempts reached' else 'Submission or recipient changed before delivery' end,
    lease_expires_at = null
  where job.intake_submission_id is not null and job.status in ('queued', 'processing')
    and (job.status = 'queued' or job.lease_expires_at <= now())
    and (job.attempts >= job.max_attempts or not public.notification_is_current(job));
  return query with candidates as (
    select job.id from public.notification_outbox job
    where job.intake_submission_id is not null
      and (job.status = 'queued' or (job.status = 'processing' and job.lease_expires_at <= now()))
      and job.available_at <= now() and job.attempts < job.max_attempts
      and public.notification_is_current(job)
    order by job.created_at, job.id for update skip locked limit p_limit
  ) update public.notification_outbox job set status = 'processing', attempts = job.attempts + 1,
    claimed_at = now(), claimed_by = p_worker_id, lease_token = gen_random_uuid(),
    lease_expires_at = now() + make_interval(secs => p_lease_seconds), last_error = null
    from candidates where job.id = candidates.id returning job.*;
end;
$$;
revoke all on function public.notification_is_current(public.notification_outbox) from public, anon, authenticated;
revoke all on function public.claim_intake_notification_jobs(integer, text, integer) from public, anon, authenticated;
grant execute on function public.claim_intake_notification_jobs(integer, text, integer) to service_role;
