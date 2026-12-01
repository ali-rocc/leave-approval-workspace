-- Calendar-year annual leave accounting. Each employee receives a 21-day
-- entitlement. Approved annual leave is snapshotted against the clinic's
-- Saturday-through-Thursday workweek or a doctor's persisted schedule.

alter table public.leave_requests
add column leave_category_code text;

update public.leave_requests request
set leave_category_code = coalesce(
  (
    select category.code
    from public.leave_categories category
    where lower(btrim(category.name)) = lower(btrim(request.leave_category))
       or lower(category.code) = lower(btrim(request.leave_category))
    order by
      case
        when lower(btrim(category.name)) = lower(btrim(request.leave_category))
          then 0
        else 1
      end,
      category.display_order
    limit 1
  ),
  case
    when lower(btrim(coalesce(request.leave_category, ''))) in (
      'annual leave',
      'annual_leave'
    ) then 'annual_leave'
    when request.request_kind = 'excuse' then 'excuse'
    when request.start_time is not null then 'permission'
    else 'other'
  end
);

alter table public.leave_requests
alter column leave_category_code set not null;

alter table public.leave_requests
alter column leave_category_code set default 'other';

alter table public.leave_requests
add constraint leave_requests_leave_category_code_fk
foreign key (leave_category_code)
references public.leave_categories(code)
on delete restrict;

create index leave_requests_leave_category_code_idx
  on public.leave_requests (leave_category_code, status, start_date);

create table public.annual_leave_accounts (
  employee_id text not null
    references public.employees(id) on delete restrict,
  leave_year smallint not null,
  entitlement_days smallint not null default 21,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (employee_id, leave_year),
  constraint annual_leave_accounts_year_check check (
    leave_year between 2000 and 9999
  ),
  constraint annual_leave_accounts_entitlement_check check (
    entitlement_days = 21
  ),
  constraint annual_leave_accounts_version_positive check (version >= 1)
);

create table public.annual_leave_request_dates (
  leave_request_id text not null
    references public.leave_requests(id) on delete restrict,
  approval_cycle integer not null,
  leave_date date not null,
  leave_year smallint not null,
  employee_id text not null
    references public.employees(id) on delete restrict,
  counting_method text not null,
  created_at timestamptz not null default now(),
  primary key (leave_request_id, approval_cycle, leave_date),
  constraint annual_leave_request_dates_cycle_positive check (
    approval_cycle >= 1
  ),
  constraint annual_leave_request_dates_year_check check (
    leave_year between 2000 and 9999
    and leave_year = extract(year from leave_date)::smallint
  ),
  constraint annual_leave_request_dates_counting_method_check check (
    counting_method in ('clinic_workweek', 'doctor_schedule')
  )
);

create index annual_leave_request_dates_employee_date_idx
  on public.annual_leave_request_dates (employee_id, leave_date);

create table public.annual_leave_ledger (
  id text primary key default gen_random_uuid()::text,
  employee_id text not null,
  leave_year smallint not null,
  entry_type text not null,
  days_delta smallint not null,
  leave_request_id text
    references public.leave_requests(id) on delete restrict,
  approval_cycle integer,
  reversal_of_entry_id text
    references public.annual_leave_ledger(id) on delete restrict,
  actor_user_id text references public.users(id) on delete set null,
  note text,
  created_at timestamptz not null default now(),
  constraint annual_leave_ledger_account_fk
    foreign key (employee_id, leave_year)
    references public.annual_leave_accounts(employee_id, leave_year)
    on delete restrict,
  constraint annual_leave_ledger_year_check check (
    leave_year between 2000 and 9999
  ),
  constraint annual_leave_ledger_entry_type_check check (
    entry_type in ('request_debit', 'request_credit', 'manual_adjustment')
  ),
  constraint annual_leave_ledger_delta_check check (
    days_delta between -366 and 366 and days_delta <> 0
  ),
  constraint annual_leave_ledger_cycle_positive check (
    approval_cycle is null or approval_cycle >= 1
  ),
  constraint annual_leave_ledger_note_not_blank check (
    note is null or btrim(note) <> ''
  ),
  constraint annual_leave_ledger_entry_shape_check check (
    (
      entry_type = 'request_debit'
      and days_delta < 0
      and leave_request_id is not null
      and approval_cycle is not null
      and reversal_of_entry_id is null
    )
    or
    (
      entry_type = 'request_credit'
      and days_delta > 0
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

create unique index annual_leave_ledger_request_debit_unique
  on public.annual_leave_ledger (
    leave_request_id,
    approval_cycle,
    leave_year
  )
  where entry_type = 'request_debit';

create unique index annual_leave_ledger_request_credit_reversal_unique
  on public.annual_leave_ledger (reversal_of_entry_id)
  where entry_type = 'request_credit';

create index annual_leave_ledger_employee_year_idx
  on public.annual_leave_ledger (employee_id, leave_year, created_at, id);

create index annual_leave_ledger_request_idx
  on public.annual_leave_ledger (leave_request_id, approval_cycle, id);

create function public.validate_annual_leave_request_date()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  request_row public.leave_requests%rowtype;
begin
  select * into request_row
  from public.leave_requests
  where id = new.leave_request_id;

  if not found
    or request_row.leave_category_code <> 'annual_leave'
    or request_row.employee_id is null
    or request_row.employee_id <> new.employee_id
    or new.leave_date < request_row.start_date
    or new.leave_date > request_row.end_date
    or (
      request_row.department_code = 'doctors'
      and new.counting_method <> 'doctor_schedule'
    )
    or (
      request_row.department_code <> 'doctors'
      and new.counting_method <> 'clinic_workweek'
    )
  then
    raise exception 'invalid annual leave request date snapshot';
  end if;

  return new;
end;
$$;

create function public.validate_annual_leave_ledger_entry()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  debit_row public.annual_leave_ledger%rowtype;
  request_employee_id text;
  request_category_code text;
  request_cycle integer;
  snapshot_days integer;
begin
  if new.entry_type = 'request_debit' then
    select employee_id, leave_category_code, approval_cycle
    into request_employee_id, request_category_code, request_cycle
    from public.leave_requests
    where id = new.leave_request_id;

    select count(*)::integer into snapshot_days
    from public.annual_leave_request_dates snapshot
    where snapshot.leave_request_id = new.leave_request_id
      and snapshot.approval_cycle = new.approval_cycle
      and snapshot.employee_id = new.employee_id
      and snapshot.leave_year = new.leave_year;

    if request_employee_id is null
      or request_employee_id <> new.employee_id
      or request_category_code <> 'annual_leave'
      or request_cycle <> new.approval_cycle
      or snapshot_days <> -new.days_delta
    then
      raise exception 'annual leave debit does not match its request snapshot';
    end if;
  elsif new.entry_type = 'request_credit' then
    select * into debit_row
    from public.annual_leave_ledger
    where id = new.reversal_of_entry_id;

    if not found
      or debit_row.entry_type <> 'request_debit'
      or debit_row.employee_id <> new.employee_id
      or debit_row.leave_year <> new.leave_year
      or debit_row.leave_request_id <> new.leave_request_id
      or debit_row.approval_cycle <> new.approval_cycle
      or new.days_delta <> -debit_row.days_delta
    then
      raise exception 'annual leave credit does not exactly reverse its debit';
    end if;
  end if;

  return new;
end;
$$;

create function public.create_current_annual_leave_account()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  insert into public.annual_leave_accounts (employee_id, leave_year)
  values (
    new.id,
    extract(year from timezone('Asia/Riyadh', now()))::smallint
  )
  on conflict (employee_id, leave_year) do nothing;
  return new;
end;
$$;

create trigger annual_leave_accounts_set_updated_at
before update on public.annual_leave_accounts
for each row execute function public.set_updated_at();

create trigger employees_create_current_annual_leave_account
after insert on public.employees
for each row execute function public.create_current_annual_leave_account();

create trigger annual_leave_request_dates_validate_insert
before insert on public.annual_leave_request_dates
for each row execute function public.validate_annual_leave_request_date();

create trigger annual_leave_ledger_validate_insert
before insert on public.annual_leave_ledger
for each row execute function public.validate_annual_leave_ledger_entry();

create trigger annual_leave_request_dates_immutable_update
before update on public.annual_leave_request_dates
for each row execute function public.prevent_immutable_change();

create trigger annual_leave_request_dates_immutable_delete
before delete on public.annual_leave_request_dates
for each row execute function public.prevent_immutable_change();

create trigger annual_leave_ledger_immutable_update
before update on public.annual_leave_ledger
for each row execute function public.prevent_immutable_change();

create trigger annual_leave_ledger_immutable_delete
before delete on public.annual_leave_ledger
for each row execute function public.prevent_immutable_change();

-- Give every current roster record its current Riyadh calendar-year account.
insert into public.annual_leave_accounts (employee_id, leave_year)
select
  employee.id,
  extract(year from timezone('Asia/Riyadh', now()))::smallint
from public.employees employee
on conflict (employee_id, leave_year) do nothing;

-- Snapshot chargeable dates for every linked annual request. Only currently
-- approved requests receive a debit below. Historical doctor dates use the
-- persisted doctor schedule, including alternating attendance weeks.
with request_days as (
  select
    request.id as leave_request_id,
    request.approval_cycle,
    request.employee_id,
    request.department_code,
    day::date as leave_date
  from public.leave_requests request
  cross join lateral generate_series(
    request.start_date::timestamp,
    request.end_date::timestamp,
    interval '1 day'
  ) day
  where request.leave_category_code = 'annual_leave'
    and request.employee_id is not null
), chargeable_dates as (
  select
    day.leave_request_id,
    day.approval_cycle,
    day.leave_date,
    day.employee_id,
    case
      when day.department_code = 'doctors'
        then 'doctor_schedule'
      else 'clinic_workweek'
    end as counting_method
  from request_days day
  where extract(dow from day.leave_date)::integer <> 5
    and (
      (
        day.department_code <> 'doctors'
      )
      or exists (
        select 1
        from public.doctors doctor
        join public.doctor_schedule_entries schedule
          on schedule.doctor_code = doctor.code
        where doctor.employee_id = day.employee_id
          and schedule.weekday = extract(dow from day.leave_date)::integer
          and (
            schedule.recurrence = 'weekly'
            or (
              schedule.recurrence = 'alternating'
              and doctor.alternating_week_anchor is not null
              and mod(
                (
                  (
                    day.leave_date
                    - extract(dow from day.leave_date)::integer
                  )
                  - (
                    doctor.alternating_week_anchor
                    - extract(
                      dow from doctor.alternating_week_anchor
                    )::integer
                  )
                ) / 7,
                2
              ) = 0
            )
          )
      )
    )
)
insert into public.annual_leave_request_dates (
  leave_request_id,
  approval_cycle,
  leave_date,
  leave_year,
  employee_id,
  counting_method
)
select
  leave_request_id,
  approval_cycle,
  leave_date,
  extract(year from leave_date)::smallint,
  employee_id,
  counting_method
from chargeable_dates
on conflict (leave_request_id, approval_cycle, leave_date) do nothing;

-- Cross-year requests need one locked account and one aggregate debit per year.
insert into public.annual_leave_accounts (employee_id, leave_year)
select distinct
  snapshot.employee_id,
  snapshot.leave_year
from public.annual_leave_request_dates snapshot
on conflict (employee_id, leave_year) do nothing;

insert into public.annual_leave_ledger (
  employee_id,
  leave_year,
  entry_type,
  days_delta,
  leave_request_id,
  approval_cycle,
  note
)
select
  snapshot.employee_id,
  snapshot.leave_year,
  'request_debit',
  -count(*)::smallint,
  snapshot.leave_request_id,
  snapshot.approval_cycle,
  'Backfilled from an approved annual leave request'
from public.annual_leave_request_dates snapshot
join public.leave_requests request
  on request.id = snapshot.leave_request_id
  and request.approval_cycle = snapshot.approval_cycle
where request.status = 'approved'
group by
  snapshot.employee_id,
  snapshot.leave_year,
  snapshot.leave_request_id,
  snapshot.approval_cycle
on conflict (leave_request_id, approval_cycle, leave_year)
  where entry_type = 'request_debit'
do nothing;

update public.annual_leave_accounts account
set version = account.version + 1
where exists (
  select 1
  from public.annual_leave_ledger ledger
  where ledger.employee_id = account.employee_id
    and ledger.leave_year = account.leave_year
    and ledger.entry_type = 'request_debit'
    and ledger.note = 'Backfilled from an approved annual leave request'
);

alter table public.annual_leave_accounts enable row level security;
alter table public.annual_leave_request_dates enable row level security;
alter table public.annual_leave_ledger enable row level security;

revoke all on function public.create_current_annual_leave_account() from public;
revoke all on function public.validate_annual_leave_request_date() from public;
revoke all on function public.validate_annual_leave_ledger_entry() from public;
