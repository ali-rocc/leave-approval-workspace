-- Additive test pilot. Calendar-year history is not rewritten or deleted.
create table public.employee_leave_profiles (
  employee_id text primary key references public.employees(id),
  commencement date not null,
  employee_type text not null check (employee_type in ('existing','new')),
  probation_end date,
  probation_allowance integer not null check (probation_allowance between 0 and 60),
  probation_opening_used integer not null default 0 check (probation_opening_used >= 0),
  version integer not null default 1,
  activated_at timestamptz not null default now(),
  check (probation_end is null or probation_end > commencement)
);
create table public.employee_leave_contracts (
  id uuid primary key default gen_random_uuid(),
  employee_id text not null references public.employee_leave_profiles(employee_id),
  starts_on date not null,
  ends_on date not null check (ends_on > starts_on),
  years integer not null check (years in (1,2)),
  unique(employee_id, starts_on)
);
create table public.service_leave_periods (
  id uuid primary key default gen_random_uuid(),
  employee_id text not null references public.employee_leave_profiles(employee_id),
  contract_id uuid not null references public.employee_leave_contracts(id),
  starts_on date not null,
  ends_on date not null check (ends_on > starts_on),
  entitlement integer not null check (entitlement between 1 and 60),
  unique(employee_id, starts_on), unique(id, employee_id)
);
create table public.service_leave_ledger (
  id uuid primary key default gen_random_uuid(),
  employee_id text not null,
  period_id uuid not null,
  kind text not null check (kind in ('debit','credit','opening','adjustment','carry_out','carry_in')),
  days integer not null check (days <> 0),
  request_id text references public.leave_requests(id),
  approval_cycle integer,
  leave_date date,
  borrowed boolean not null default false,
  reversal_id uuid unique references public.service_leave_ledger(id),
  transfer_id uuid,
  actor_id text not null references public.users(id),
  note text not null check (length(btrim(note)) > 0),
  created_at timestamptz not null default now(),
  foreign key (period_id, employee_id) references public.service_leave_periods(id, employee_id),
  check ((kind = 'debit' and days = -1 and request_id is not null and approval_cycle > 0 and leave_date is not null and reversal_id is null)
    or (kind = 'credit' and days = 1 and request_id is not null and reversal_id is not null and leave_date is not null)
    or (kind in ('opening','adjustment') and request_id is null and reversal_id is null)
    or (kind = 'carry_out' and days < 0 and transfer_id is not null and request_id is null)
    or (kind = 'carry_in' and days > 0 and transfer_id is not null and request_id is null))
);
create unique index service_leave_debit_once on public.service_leave_ledger(request_id, approval_cycle, leave_date) where kind = 'debit';
create unique index service_leave_transfer_once on public.service_leave_ledger(transfer_id, kind) where transfer_id is not null;
create index service_leave_balance on public.service_leave_ledger(employee_id, period_id);
create table public.service_leave_audit (
  id uuid primary key default gen_random_uuid(), employee_id text not null references public.employees(id),
  actor_id text not null references public.users(id), action text not null, details jsonb not null,
  note text not null, created_at timestamptz not null default now()
);
create function public.service_leave_immutable() returns trigger language plpgsql as $$
begin raise exception 'Leave accounting history is immutable'; end; $$;
create trigger service_leave_ledger_immutable before update or delete on public.service_leave_ledger for each row execute function public.service_leave_immutable();
create trigger service_leave_audit_immutable before update or delete on public.service_leave_audit for each row execute function public.service_leave_immutable();
alter table public.employee_leave_profiles enable row level security;
alter table public.employee_leave_contracts enable row level security;
alter table public.service_leave_periods enable row level security;
alter table public.service_leave_ledger enable row level security;
alter table public.service_leave_audit enable row level security;
revoke all on public.employee_leave_profiles, public.employee_leave_contracts, public.service_leave_periods, public.service_leave_ledger, public.service_leave_audit from anon, authenticated;
grant select, insert, update on public.employee_leave_profiles to service_role;
grant select, insert on public.employee_leave_contracts, public.service_leave_periods, public.service_leave_ledger, public.service_leave_audit to service_role;

alter table public.notification_outbox add column service_period_id uuid references public.service_leave_periods(id);
do $$ declare rule text; begin
  select pg_get_constraintdef(oid) into rule from pg_constraint where conrelid='public.notification_outbox'::regclass and conname='notification_outbox_event_type_check';
  alter table public.notification_outbox drop constraint notification_outbox_event_type_check;
  execute 'alter table public.notification_outbox add constraint notification_outbox_event_type_check check (' || substring(rule from 8 for length(rule)-8) || ' or event_type = ''annual_leave_reminder'')';
  select pg_get_constraintdef(oid) into rule from pg_constraint where conrelid='public.notification_outbox'::regclass and conname='notification_outbox_subject_check';
  alter table public.notification_outbox drop constraint notification_outbox_subject_check;
  execute 'alter table public.notification_outbox add constraint notification_outbox_subject_check check ((' || substring(rule from 8 for length(rule)-8) || ') and service_period_id is null or (event_type = ''annual_leave_reminder'' and service_period_id is not null and recipient_user_id is not null and leave_request_id is null and email_change_request_id is null and intake_submission_id is null and birthday_employee_id is null))';
end $$;
alter function public.notification_is_current(public.notification_outbox) rename to notification_is_current_before_service_leave;
create function public.notification_is_current(job public.notification_outbox) returns boolean language sql stable security definer set search_path=public,pg_temp as $$
select case when job.event_type = 'annual_leave_reminder' then exists (
 select 1 from public.service_leave_periods p join public.employees e on e.id=p.employee_id
 join public.users u on u.id=job.recipient_user_id
 where p.id=job.service_period_id and e.is_active and u.is_active and u.role='hr_manager' and lower(u.email)=job.recipient_email
 and (now() at time zone 'Asia/Riyadh')::date >= p.ends_on - 60 and (now() at time zone 'Asia/Riyadh')::date < p.ends_on
 and p.entitlement + coalesce((select sum(l.days) from public.service_leave_ledger l where l.period_id=p.id),0) > 0
) else public.notification_is_current_before_service_leave(job) end;
$$;
revoke all on function public.notification_is_current_before_service_leave(public.notification_outbox), public.notification_is_current(public.notification_outbox), public.service_leave_immutable() from public,anon,authenticated;

-- Separate claims keep older application releases from receiving a new payload shape.
do $$ declare definition text; begin
  select pg_get_functiondef('public.claim_email_notification_jobs(integer,text,integer)'::regprocedure) into definition;
  if position('and job.intake_submission_id is null' in definition)=0 then raise exception 'Unexpected legacy claim definition'; end if;
  execute replace(definition,'and job.intake_submission_id is null','and job.service_period_id is null and job.intake_submission_id is null');
end $$;
create function public.enqueue_service_leave_reminders() returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare queued integer; begin
  insert into public.notification_outbox(event_key,event_type,service_period_id,recipient_user_id,recipient_email,recipient_display_name)
  select 'service-leave-reminder:'||p.id||':'||u.id,'annual_leave_reminder',p.id,u.id,lower(u.email),u.display_name
  from public.service_leave_periods p join public.employees e on e.id=p.employee_id cross join public.users u
  where e.is_active and u.is_active and u.role='hr_manager'
    and (now() at time zone 'Asia/Riyadh')::date >= p.ends_on-60 and (now() at time zone 'Asia/Riyadh')::date < p.ends_on
    and p.entitlement + coalesce((select sum(l.days) from public.service_leave_ledger l where l.period_id=p.id),0)>0
  on conflict(event_key) do nothing;
  get diagnostics queued=row_count; return queued;
end; $$;
create function public.claim_service_leave_reminders(p_limit integer,p_worker_id text,p_lease_seconds integer default 300)
returns setof public.notification_outbox language plpgsql security definer set search_path=public,pg_temp as $$
begin
  if p_limit<1 or p_limit>25 or length(trim(p_worker_id)) not between 1 and 100 or p_lease_seconds not between 30 and 1800 then raise exception 'Invalid delivery lease'; end if;
  update public.notification_outbox job set status=case when attempts>=max_attempts then 'failed' else 'cancelled' end,
    last_error='Reminder no longer eligible or maximum attempts reached',lease_expires_at=null
  where service_period_id is not null and status in ('queued','processing') and (status='queued' or lease_expires_at<=now())
    and (attempts>=max_attempts or not public.notification_is_current(job));
  return query with candidates as (
    select job.id from public.notification_outbox job where service_period_id is not null
      and (status='queued' or (status='processing' and lease_expires_at<=now())) and available_at<=now() and attempts<max_attempts
      and public.notification_is_current(job) order by created_at,id for update skip locked limit p_limit
  ) update public.notification_outbox job set status='processing',attempts=attempts+1,claimed_at=now(),claimed_by=p_worker_id,
    lease_token=gen_random_uuid(),lease_expires_at=now()+make_interval(secs=>p_lease_seconds),last_error=null
    from candidates where job.id=candidates.id returning job.*;
end; $$;
revoke all on function public.enqueue_service_leave_reminders(),public.claim_service_leave_reminders(integer,text,integer) from public,anon,authenticated;
