-- Monthly excuse accounting. Each employee receives 240 minutes in each
-- calendar month. Only a final approval consumes the balance.

create table public.excuse_balance_accounts (
  employee_id text not null
    references public.employees(id) on delete restrict,
  allowance_month date not null,
  entitlement_minutes smallint not null default 240,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (employee_id, allowance_month),
  constraint excuse_balance_accounts_month_check check (
    allowance_month = date_trunc('month', allowance_month)::date
    and extract(year from allowance_month)::integer >= 2000
  ),
  constraint excuse_balance_accounts_entitlement_check check (
    entitlement_minutes = 240
  ),
  constraint excuse_balance_accounts_version_positive check (version >= 1)
);

create table public.excuse_request_charges (
  leave_request_id text not null
    references public.leave_requests(id) on delete restrict,
  approval_cycle integer not null,
  allowance_month date not null,
  employee_id text not null
    references public.employees(id) on delete restrict,
  minutes smallint not null,
  created_at timestamptz not null default now(),
  primary key (leave_request_id, approval_cycle, allowance_month),
  constraint excuse_request_charges_cycle_positive check (approval_cycle >= 1),
  constraint excuse_request_charges_month_check check (
    allowance_month = date_trunc('month', allowance_month)::date
    and extract(year from allowance_month)::integer >= 2000
  ),
  constraint excuse_request_charges_minutes_check check (
    minutes between 1 and 1440 and minutes % 30 = 0
  )
);

create index excuse_request_charges_employee_month_idx
  on public.excuse_request_charges (employee_id, allowance_month);

create table public.excuse_balance_ledger (
  id text primary key default gen_random_uuid()::text,
  employee_id text not null,
  allowance_month date not null,
  entry_type text not null,
  minutes_delta integer not null,
  leave_request_id text
    references public.leave_requests(id) on delete restrict,
  approval_cycle integer,
  reversal_of_entry_id text
    references public.excuse_balance_ledger(id) on delete restrict,
  actor_user_id text references public.users(id) on delete set null,
  note text,
  created_at timestamptz not null default now(),
  constraint excuse_balance_ledger_account_fk
    foreign key (employee_id, allowance_month)
    references public.excuse_balance_accounts(employee_id, allowance_month)
    on delete restrict,
  constraint excuse_balance_ledger_entry_type_check check (
    entry_type in ('request_debit', 'request_credit', 'manual_adjustment')
  ),
  constraint excuse_balance_ledger_delta_check check (
    minutes_delta between -1440 and 1440
    and minutes_delta <> 0
    and minutes_delta % 30 = 0
  ),
  constraint excuse_balance_ledger_cycle_positive check (
    approval_cycle is null or approval_cycle >= 1
  ),
  constraint excuse_balance_ledger_note_not_blank check (
    note is null or btrim(note) <> ''
  ),
  constraint excuse_balance_ledger_entry_shape_check check (
    (
      entry_type = 'request_debit'
      and minutes_delta < 0
      and leave_request_id is not null
      and approval_cycle is not null
      and reversal_of_entry_id is null
    )
    or
    (
      entry_type = 'request_credit'
      and minutes_delta > 0
      and leave_request_id is not null
      and approval_cycle is not null
      and reversal_of_entry_id is not null
    )
    or
    (
      entry_type = 'manual_adjustment'
      and leave_request_id is null
      and approval_cycle is null
      and reversal_of_entry_id is null
      and actor_user_id is not null
      and note is not null
      and btrim(note) <> ''
    )
  )
);

create unique index excuse_balance_ledger_request_debit_unique
  on public.excuse_balance_ledger (
    leave_request_id,
    approval_cycle,
    allowance_month
  )
  where entry_type = 'request_debit';

create unique index excuse_balance_ledger_request_credit_reversal_unique
  on public.excuse_balance_ledger (reversal_of_entry_id)
  where entry_type = 'request_credit';

create index excuse_balance_ledger_employee_month_idx
  on public.excuse_balance_ledger (
    employee_id,
    allowance_month,
    created_at,
    id
  );

create index excuse_balance_ledger_request_idx
  on public.excuse_balance_ledger (leave_request_id, approval_cycle, id);

create function public.validate_excuse_request_charge()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  request_employee_id text;
  request_kind_value text;
  request_month date;
  request_duration integer;
begin
  select
    request.employee_id,
    request.request_kind,
    date_trunc('month', request.start_date)::date,
    leave_type.duration_minutes
  into
    request_employee_id,
    request_kind_value,
    request_month,
    request_duration
  from public.leave_requests request
  join public.leave_types leave_type on leave_type.code = request.leave_type_code
  where request.id = new.leave_request_id
    and request.start_date = request.end_date;

  if not found
    or request_kind_value <> 'excuse'
    or request_employee_id is null
    or request_employee_id <> new.employee_id
    or request_month <> new.allowance_month
    or request_duration is null
    or request_duration <> new.minutes
  then
    raise exception 'invalid excuse request charge snapshot';
  end if;

  return new;
end;
$$;

create function public.validate_excuse_balance_ledger_entry()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  debit_row public.excuse_balance_ledger%rowtype;
  request_employee_id text;
  request_kind_value text;
  request_cycle integer;
  snapshot_minutes integer;
begin
  if new.entry_type = 'request_debit' then
    select employee_id, request_kind, approval_cycle
    into request_employee_id, request_kind_value, request_cycle
    from public.leave_requests
    where id = new.leave_request_id;

    select coalesce(sum(snapshot.minutes), 0)::integer
    into snapshot_minutes
    from public.excuse_request_charges snapshot
    where snapshot.leave_request_id = new.leave_request_id
      and snapshot.approval_cycle = new.approval_cycle
      and snapshot.employee_id = new.employee_id
      and snapshot.allowance_month = new.allowance_month;

    if request_employee_id is null
      or request_employee_id <> new.employee_id
      or request_kind_value <> 'excuse'
      or request_cycle <> new.approval_cycle
      or snapshot_minutes <> -new.minutes_delta
    then
      raise exception 'excuse debit does not match its request snapshot';
    end if;
  elsif new.entry_type = 'request_credit' then
    select * into debit_row
    from public.excuse_balance_ledger
    where id = new.reversal_of_entry_id;

    if not found
      or debit_row.entry_type <> 'request_debit'
      or debit_row.employee_id <> new.employee_id
      or debit_row.allowance_month <> new.allowance_month
      or debit_row.leave_request_id <> new.leave_request_id
      or debit_row.approval_cycle <> new.approval_cycle
      or new.minutes_delta <> -debit_row.minutes_delta
    then
      raise exception 'excuse credit does not exactly reverse its debit';
    end if;
  end if;

  return new;
end;
$$;

create function public.create_current_excuse_balance_account()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  insert into public.excuse_balance_accounts (employee_id, allowance_month)
  values (
    new.id,
    date_trunc('month', timezone('Asia/Riyadh', now()))::date
  )
  on conflict (employee_id, allowance_month) do nothing;
  return new;
end;
$$;

create trigger excuse_balance_accounts_set_updated_at
before update on public.excuse_balance_accounts
for each row execute function public.set_updated_at();

create trigger employees_create_current_excuse_balance_account
after insert on public.employees
for each row execute function public.create_current_excuse_balance_account();

create trigger excuse_request_charges_validate_insert
before insert on public.excuse_request_charges
for each row execute function public.validate_excuse_request_charge();

create trigger excuse_balance_ledger_validate_insert
before insert on public.excuse_balance_ledger
for each row execute function public.validate_excuse_balance_ledger_entry();

create trigger excuse_request_charges_immutable_update
before update on public.excuse_request_charges
for each row execute function public.prevent_immutable_change();

create trigger excuse_request_charges_immutable_delete
before delete on public.excuse_request_charges
for each row execute function public.prevent_immutable_change();

create trigger excuse_balance_ledger_immutable_update
before update on public.excuse_balance_ledger
for each row execute function public.prevent_immutable_change();

create trigger excuse_balance_ledger_immutable_delete
before delete on public.excuse_balance_ledger
for each row execute function public.prevent_immutable_change();

insert into public.excuse_balance_accounts (employee_id, allowance_month)
select
  employee.id,
  date_trunc('month', timezone('Asia/Riyadh', now()))::date
from public.employees employee
on conflict (employee_id, allowance_month) do nothing;

-- Reconcile only an exact active-roster email match. The immutable submitted
-- email and historical department remain unchanged.
update public.leave_requests request
set employee_id = employee.id
from public.employees employee
where request.request_kind = 'excuse'
  and request.employee_id is null
  and employee.is_active = true
  and lower(employee.email) = lower(request.employee_email);

-- Backfill only durably linked legacy requests. Approved overages are retained
-- faithfully and may make a historical month negative; new approvals are
-- blocked until the balance is corrected. Unresolved legacy requests remain
-- visible but cannot be newly approved.
insert into public.excuse_request_charges (
  leave_request_id,
  approval_cycle,
  allowance_month,
  employee_id,
  minutes
)
select
  request.id,
  request.approval_cycle,
  date_trunc('month', request.start_date)::date,
  request.employee_id,
  leave_type.duration_minutes
from public.leave_requests request
join public.leave_types leave_type on leave_type.code = request.leave_type_code
where request.request_kind = 'excuse'
  and request.employee_id is not null
  and leave_type.duration_minutes is not null
  and leave_type.duration_minutes > 0
on conflict (leave_request_id, approval_cycle, allowance_month) do nothing;

insert into public.excuse_balance_accounts (employee_id, allowance_month)
select distinct employee_id, allowance_month
from public.excuse_request_charges
on conflict (employee_id, allowance_month) do nothing;

insert into public.excuse_balance_ledger (
  employee_id,
  allowance_month,
  entry_type,
  minutes_delta,
  leave_request_id,
  approval_cycle,
  note
)
select
  snapshot.employee_id,
  snapshot.allowance_month,
  'request_debit',
  -sum(snapshot.minutes)::integer,
  snapshot.leave_request_id,
  snapshot.approval_cycle,
  'Backfilled from an approved excuse request'
from public.excuse_request_charges snapshot
join public.leave_requests request
  on request.id = snapshot.leave_request_id
  and request.approval_cycle = snapshot.approval_cycle
where request.status = 'approved'
group by
  snapshot.employee_id,
  snapshot.allowance_month,
  snapshot.leave_request_id,
  snapshot.approval_cycle
on conflict (leave_request_id, approval_cycle, allowance_month)
  where entry_type = 'request_debit'
do nothing;

update public.excuse_balance_accounts account
set version = account.version + 1
where exists (
  select 1
  from public.excuse_balance_ledger ledger
  where ledger.employee_id = account.employee_id
    and ledger.allowance_month = account.allowance_month
    and ledger.entry_type = 'request_debit'
    and ledger.note = 'Backfilled from an approved excuse request'
);

alter table public.excuse_balance_accounts enable row level security;
alter table public.excuse_request_charges enable row level security;
alter table public.excuse_balance_ledger enable row level security;

revoke all on public.excuse_balance_accounts from anon, authenticated;
revoke all on public.excuse_request_charges from anon, authenticated;
revoke all on public.excuse_balance_ledger from anon, authenticated;
revoke all on function public.create_current_excuse_balance_account() from public;
revoke all on function public.validate_excuse_request_charge() from public;
revoke all on function public.validate_excuse_balance_ledger_entry() from public;
