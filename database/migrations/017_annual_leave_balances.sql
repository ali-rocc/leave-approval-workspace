-- SQLite parity for calendar-year annual leave accounting. Runtime production
-- data is stored in Supabase Postgres.

-- SQLite cannot add a non-null REFERENCES column to a populated table. The
-- column is non-null with a stable default and the triggers below enforce the
-- same reference rule as the Postgres foreign key.
alter table leave_requests
add column leave_category_code text not null default 'other';

update leave_requests
set leave_category_code = coalesce(
  (
    select category.code
    from leave_categories category
    where lower(trim(category.name)) = lower(trim(leave_requests.leave_category))
       or lower(category.code) = lower(trim(leave_requests.leave_category))
    order by
      case
        when lower(trim(category.name)) = lower(trim(leave_requests.leave_category))
          then 0
        else 1
      end,
      category.display_order
    limit 1
  ),
  case
    when lower(trim(coalesce(leave_category, ''))) in (
      'annual leave',
      'annual_leave'
    ) then 'annual_leave'
    when request_kind = 'excuse' then 'excuse'
    when start_time is not null then 'permission'
    else 'other'
  end
);

create trigger leave_requests_validate_category_code_insert
before insert on leave_requests
for each row
when not exists (
  select 1 from leave_categories where code = new.leave_category_code
)
begin
  select raise(abort, 'foreign key constraint failed: leave_category_code');
end;

create trigger leave_requests_validate_category_code_update
before update of leave_category_code on leave_requests
for each row
when not exists (
  select 1 from leave_categories where code = new.leave_category_code
)
begin
  select raise(abort, 'foreign key constraint failed: leave_category_code');
end;

create trigger leave_categories_restrict_used_code_delete
before delete on leave_categories
for each row
when exists (
  select 1 from leave_requests where leave_category_code = old.code
)
begin
  select raise(abort, 'foreign key constraint failed: leave_category_code');
end;

create index leave_requests_leave_category_code_idx
  on leave_requests (leave_category_code, status, start_date);

create table annual_leave_accounts (
  employee_id text not null references employees(id) on delete restrict,
  leave_year integer not null,
  entitlement_days integer not null default 21,
  version integer not null default 1,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  primary key (employee_id, leave_year),
  constraint annual_leave_accounts_year_check check (
    leave_year between 2000 and 9999
  ),
  constraint annual_leave_accounts_entitlement_check check (
    entitlement_days = 21
  ),
  constraint annual_leave_accounts_version_positive check (version >= 1)
) strict;

create table annual_leave_request_dates (
  leave_request_id text not null
    references leave_requests(id) on delete restrict,
  approval_cycle integer not null,
  leave_date text not null,
  leave_year integer not null,
  employee_id text not null references employees(id) on delete restrict,
  counting_method text not null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  primary key (leave_request_id, approval_cycle, leave_date),
  constraint annual_leave_request_dates_cycle_positive check (
    approval_cycle >= 1
  ),
  constraint annual_leave_request_dates_date_format check (
    length(leave_date) = 10
    and strftime('%Y-%m-%d', leave_date, '+0 days') = leave_date
  ),
  constraint annual_leave_request_dates_year_check check (
    leave_year between 2000 and 9999
    and leave_year = cast(substr(leave_date, 1, 4) as integer)
  ),
  constraint annual_leave_request_dates_counting_method_check check (
    counting_method in ('clinic_workweek', 'doctor_schedule')
  )
) strict;

create index annual_leave_request_dates_employee_date_idx
  on annual_leave_request_dates (employee_id, leave_date);

create table annual_leave_ledger (
  id text primary key not null,
  employee_id text not null,
  leave_year integer not null,
  entry_type text not null,
  days_delta integer not null,
  leave_request_id text references leave_requests(id) on delete restrict,
  approval_cycle integer,
  reversal_of_entry_id text
    references annual_leave_ledger(id) on delete restrict,
  actor_user_id text references users(id) on delete set null,
  note text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint annual_leave_ledger_account_fk
    foreign key (employee_id, leave_year)
    references annual_leave_accounts(employee_id, leave_year)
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
    note is null or trim(note) <> ''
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
      and trim(note) <> ''
    )
  )
) strict;

create unique index annual_leave_ledger_request_debit_unique
  on annual_leave_ledger (
    leave_request_id,
    approval_cycle,
    leave_year
  )
  where entry_type = 'request_debit';

create unique index annual_leave_ledger_request_credit_reversal_unique
  on annual_leave_ledger (reversal_of_entry_id)
  where entry_type = 'request_credit';

create index annual_leave_ledger_employee_year_idx
  on annual_leave_ledger (employee_id, leave_year, created_at, id);

create index annual_leave_ledger_request_idx
  on annual_leave_ledger (leave_request_id, approval_cycle, id);

create trigger annual_leave_request_dates_validate_insert
before insert on annual_leave_request_dates
for each row
when not exists (
  select 1
  from leave_requests request
  where request.id = new.leave_request_id
    and request.leave_category_code = 'annual_leave'
    and request.employee_id = new.employee_id
    and new.leave_date between request.start_date and request.end_date
    and (
      (
        request.department_code = 'doctors'
        and new.counting_method = 'doctor_schedule'
      )
      or (
        request.department_code <> 'doctors'
        and new.counting_method = 'clinic_workweek'
      )
    )
)
begin
  select raise(abort, 'invalid annual leave request date snapshot');
end;

create trigger annual_leave_ledger_validate_debit_insert
before insert on annual_leave_ledger
for each row
when new.entry_type = 'request_debit'
  and (
    not exists (
      select 1
      from leave_requests request
      where request.id = new.leave_request_id
        and request.employee_id = new.employee_id
        and request.leave_category_code = 'annual_leave'
        and request.approval_cycle = new.approval_cycle
    )
    or -new.days_delta <> (
      select count(*)
      from annual_leave_request_dates snapshot
      where snapshot.leave_request_id = new.leave_request_id
        and snapshot.approval_cycle = new.approval_cycle
        and snapshot.employee_id = new.employee_id
        and snapshot.leave_year = new.leave_year
    )
  )
begin
  select raise(abort, 'annual leave debit does not match its request snapshot');
end;

create trigger annual_leave_ledger_validate_credit_insert
before insert on annual_leave_ledger
for each row
when new.entry_type = 'request_credit'
  and not exists (
    select 1
    from annual_leave_ledger debit
    where debit.id = new.reversal_of_entry_id
      and debit.entry_type = 'request_debit'
      and debit.employee_id = new.employee_id
      and debit.leave_year = new.leave_year
      and debit.leave_request_id = new.leave_request_id
      and debit.approval_cycle = new.approval_cycle
      and new.days_delta = -debit.days_delta
  )
begin
  select raise(abort, 'annual leave credit does not exactly reverse its debit');
end;

create trigger annual_leave_accounts_set_updated_at
after update on annual_leave_accounts
for each row
when new.updated_at = old.updated_at
begin
  update annual_leave_accounts
  set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where employee_id = new.employee_id and leave_year = new.leave_year;
end;

create trigger employees_create_current_annual_leave_account
after insert on employees
for each row
begin
  insert or ignore into annual_leave_accounts (employee_id, leave_year)
  values (
    new.id,
    cast(strftime('%Y', 'now', '+3 hours') as integer)
  );
end;

create trigger annual_leave_request_dates_immutable_update
before update on annual_leave_request_dates
for each row
begin
  select raise(abort, 'annual leave request dates are immutable');
end;

create trigger annual_leave_request_dates_immutable_delete
before delete on annual_leave_request_dates
for each row
begin
  select raise(abort, 'annual leave request dates are immutable');
end;

create trigger annual_leave_ledger_immutable_update
before update on annual_leave_ledger
for each row
begin
  select raise(abort, 'annual leave ledger is immutable');
end;

create trigger annual_leave_ledger_immutable_delete
before delete on annual_leave_ledger
for each row
begin
  select raise(abort, 'annual leave ledger is immutable');
end;

insert or ignore into annual_leave_accounts (employee_id, leave_year)
select
  employee.id,
  cast(strftime('%Y', 'now', '+3 hours') as integer)
from employees employee;

-- Backfill a date-level snapshot for every linked annual leave request. Only
-- currently approved requests receive an accounting debit below.
-- The recursive range is inclusive and alternating schedules are compared by
-- Sunday-based week, matching the application schedule projector.
with recursive request_days (
  leave_request_id,
  approval_cycle,
  employee_id,
  department_code,
  leave_date,
  end_date
) as (
  select
    id,
    approval_cycle,
    employee_id,
    department_code,
    start_date,
    end_date
  from leave_requests
  where leave_category_code = 'annual_leave'
    and employee_id is not null

  union all

  select
    leave_request_id,
    approval_cycle,
    employee_id,
    department_code,
    date(leave_date, '+1 day'),
    end_date
  from request_days
  where leave_date < end_date
)
insert or ignore into annual_leave_request_dates (
  leave_request_id,
  approval_cycle,
  leave_date,
  leave_year,
  employee_id,
  counting_method
)
select
  day.leave_request_id,
  day.approval_cycle,
  day.leave_date,
  cast(substr(day.leave_date, 1, 4) as integer),
  day.employee_id,
  case
    when day.department_code = 'doctors' then 'doctor_schedule'
    else 'clinic_workweek'
  end
from request_days day
where cast(strftime('%w', day.leave_date) as integer) <> 5
  and (
    day.department_code <> 'doctors'
    or exists (
      select 1
      from doctors doctor
      join doctor_schedule_entries schedule
        on schedule.doctor_code = doctor.code
      where doctor.employee_id = day.employee_id
        and schedule.weekday = cast(strftime('%w', day.leave_date) as integer)
        and (
          schedule.recurrence = 'weekly'
          or (
            schedule.recurrence = 'alternating'
            and doctor.alternating_week_anchor is not null
            and cast(
              (
                julianday(
                  date(
                    day.leave_date,
                    printf(
                      '-%d days',
                      cast(strftime('%w', day.leave_date) as integer)
                    )
                  )
                )
                - julianday(
                  date(
                    doctor.alternating_week_anchor,
                    printf(
                      '-%d days',
                      cast(
                        strftime('%w', doctor.alternating_week_anchor)
                        as integer
                      )
                    )
                  )
                )
              ) / 7
              as integer
            ) % 2 = 0
          )
        )
    )
  );

insert or ignore into annual_leave_accounts (employee_id, leave_year)
select distinct
  snapshot.employee_id,
  snapshot.leave_year
from annual_leave_request_dates snapshot;

insert or ignore into annual_leave_ledger (
  id,
  employee_id,
  leave_year,
  entry_type,
  days_delta,
  leave_request_id,
  approval_cycle,
  note
)
select
  'backfill:' || snapshot.leave_request_id || ':'
    || snapshot.approval_cycle || ':' || snapshot.leave_year,
  snapshot.employee_id,
  snapshot.leave_year,
  'request_debit',
  -count(*),
  snapshot.leave_request_id,
  snapshot.approval_cycle,
  'Backfilled from an approved annual leave request'
from annual_leave_request_dates snapshot
join leave_requests request
  on request.id = snapshot.leave_request_id
  and request.approval_cycle = snapshot.approval_cycle
where request.status = 'approved'
group by
  snapshot.employee_id,
  snapshot.leave_year,
  snapshot.leave_request_id,
  snapshot.approval_cycle;

update annual_leave_accounts
set version = version + 1
where exists (
  select 1
  from annual_leave_ledger ledger
  where ledger.employee_id = annual_leave_accounts.employee_id
    and ledger.leave_year = annual_leave_accounts.leave_year
    and ledger.entry_type = 'request_debit'
    and ledger.note = 'Backfilled from an approved annual leave request'
);
