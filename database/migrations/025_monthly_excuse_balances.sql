-- SQLite parity for the monthly excuse allowance. Production data is stored in
-- Supabase Postgres. Each employee receives 240 minutes per calendar month.

create table excuse_balance_accounts (
  employee_id text not null references employees(id) on delete restrict,
  allowance_month text not null,
  entitlement_minutes integer not null default 240,
  version integer not null default 1,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  primary key (employee_id, allowance_month),
  constraint excuse_balance_accounts_month_check check (
    length(allowance_month) = 7
    and strftime('%Y-%m', allowance_month || '-01') is not null
    and strftime('%Y-%m', allowance_month || '-01') = allowance_month
    and cast(substr(allowance_month, 1, 4) as integer) >= 2000
  ),
  constraint excuse_balance_accounts_entitlement_check check (
    entitlement_minutes = 240
  ),
  constraint excuse_balance_accounts_version_positive check (version >= 1)
) strict;

create table excuse_request_charges (
  leave_request_id text not null
    references leave_requests(id) on delete restrict,
  approval_cycle integer not null,
  allowance_month text not null,
  employee_id text not null references employees(id) on delete restrict,
  minutes integer not null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  primary key (leave_request_id, approval_cycle, allowance_month),
  constraint excuse_request_charges_cycle_positive check (approval_cycle >= 1),
  constraint excuse_request_charges_month_check check (
    length(allowance_month) = 7
    and strftime('%Y-%m', allowance_month || '-01') is not null
    and strftime('%Y-%m', allowance_month || '-01') = allowance_month
    and cast(substr(allowance_month, 1, 4) as integer) >= 2000
  ),
  constraint excuse_request_charges_minutes_check check (
    minutes between 1 and 1440 and minutes % 30 = 0
  )
) strict;

create index excuse_request_charges_employee_month_idx
  on excuse_request_charges (employee_id, allowance_month);

create table excuse_balance_ledger (
  id text primary key not null,
  employee_id text not null,
  allowance_month text not null,
  entry_type text not null,
  minutes_delta integer not null,
  leave_request_id text references leave_requests(id) on delete restrict,
  approval_cycle integer,
  reversal_of_entry_id text
    references excuse_balance_ledger(id) on delete restrict,
  actor_user_id text references users(id) on delete set null,
  note text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint excuse_balance_ledger_account_fk
    foreign key (employee_id, allowance_month)
    references excuse_balance_accounts(employee_id, allowance_month)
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
    note is null or trim(note) <> ''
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
      and trim(note) <> ''
    )
  )
) strict;

create unique index excuse_balance_ledger_request_debit_unique
  on excuse_balance_ledger (
    leave_request_id,
    approval_cycle,
    allowance_month
  )
  where entry_type = 'request_debit';

create unique index excuse_balance_ledger_request_credit_reversal_unique
  on excuse_balance_ledger (reversal_of_entry_id)
  where entry_type = 'request_credit';

create index excuse_balance_ledger_employee_month_idx
  on excuse_balance_ledger (employee_id, allowance_month, created_at, id);

create index excuse_balance_ledger_request_idx
  on excuse_balance_ledger (leave_request_id, approval_cycle, id);

create trigger excuse_request_charges_validate_insert
before insert on excuse_request_charges
for each row
when not exists (
  select 1
  from leave_requests request
  join leave_types leave_type on leave_type.code = request.leave_type_code
  where request.id = new.leave_request_id
    and request.request_kind = 'excuse'
    and request.employee_id = new.employee_id
    and substr(request.start_date, 1, 7) = new.allowance_month
    and request.start_date = request.end_date
    and leave_type.duration_minutes = new.minutes
)
begin
  select raise(abort, 'invalid excuse request charge snapshot');
end;

create trigger excuse_balance_ledger_validate_debit_insert
before insert on excuse_balance_ledger
for each row
when new.entry_type = 'request_debit'
  and (
    not exists (
      select 1
      from leave_requests request
      where request.id = new.leave_request_id
        and request.request_kind = 'excuse'
        and request.employee_id = new.employee_id
        and request.approval_cycle = new.approval_cycle
    )
    or -new.minutes_delta <> (
      select coalesce(sum(snapshot.minutes), 0)
      from excuse_request_charges snapshot
      where snapshot.leave_request_id = new.leave_request_id
        and snapshot.approval_cycle = new.approval_cycle
        and snapshot.employee_id = new.employee_id
        and snapshot.allowance_month = new.allowance_month
    )
  )
begin
  select raise(abort, 'excuse debit does not match its request snapshot');
end;

create trigger excuse_balance_ledger_validate_credit_insert
before insert on excuse_balance_ledger
for each row
when new.entry_type = 'request_credit'
  and not exists (
    select 1
    from excuse_balance_ledger debit
    where debit.id = new.reversal_of_entry_id
      and debit.entry_type = 'request_debit'
      and debit.employee_id = new.employee_id
      and debit.allowance_month = new.allowance_month
      and debit.leave_request_id = new.leave_request_id
      and debit.approval_cycle = new.approval_cycle
      and new.minutes_delta = -debit.minutes_delta
  )
begin
  select raise(abort, 'excuse credit does not exactly reverse its debit');
end;

create trigger excuse_balance_accounts_set_updated_at
after update on excuse_balance_accounts
for each row
when new.updated_at = old.updated_at
begin
  update excuse_balance_accounts
  set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where employee_id = new.employee_id
    and allowance_month = new.allowance_month;
end;

create trigger employees_create_current_excuse_balance_account
after insert on employees
for each row
begin
  insert or ignore into excuse_balance_accounts (employee_id, allowance_month)
  values (new.id, strftime('%Y-%m', 'now', '+3 hours'));
end;

create trigger excuse_request_charges_immutable_update
before update on excuse_request_charges
for each row
begin
  select raise(abort, 'excuse request charges are immutable');
end;

create trigger excuse_request_charges_immutable_delete
before delete on excuse_request_charges
for each row
begin
  select raise(abort, 'excuse request charges are immutable');
end;

create trigger excuse_balance_ledger_immutable_update
before update on excuse_balance_ledger
for each row
begin
  select raise(abort, 'excuse balance ledger is immutable');
end;

create trigger excuse_balance_ledger_immutable_delete
before delete on excuse_balance_ledger
for each row
begin
  select raise(abort, 'excuse balance ledger is immutable');
end;

insert or ignore into excuse_balance_accounts (employee_id, allowance_month)
select employee.id, strftime('%Y-%m', 'now', '+3 hours')
from employees employee;

-- Reconcile only an exact active-roster email match. The immutable submitted
-- email and historical department remain unchanged.
update leave_requests
set employee_id = (
  select employee.id
  from employees employee
  where employee.is_active = 1
    and lower(employee.email) = lower(leave_requests.employee_email)
  limit 1
)
where request_kind = 'excuse'
  and employee_id is null
  and exists (
    select 1
    from employees employee
    where employee.is_active = 1
      and lower(employee.email) = lower(leave_requests.employee_email)
  );

-- Backfill only durably linked requests. An unresolved legacy request remains
-- visible but cannot be newly approved until it is linked to an employee.
insert or ignore into excuse_request_charges (
  leave_request_id,
  approval_cycle,
  allowance_month,
  employee_id,
  minutes
)
select
  request.id,
  request.approval_cycle,
  substr(request.start_date, 1, 7),
  request.employee_id,
  leave_type.duration_minutes
from leave_requests request
join leave_types leave_type on leave_type.code = request.leave_type_code
where request.request_kind = 'excuse'
  and request.employee_id is not null
  and leave_type.duration_minutes is not null
  and leave_type.duration_minutes > 0;

insert or ignore into excuse_balance_accounts (employee_id, allowance_month)
select distinct employee_id, allowance_month
from excuse_request_charges;

insert or ignore into excuse_balance_ledger (
  id,
  employee_id,
  allowance_month,
  entry_type,
  minutes_delta,
  leave_request_id,
  approval_cycle,
  note
)
select
  'backfill:' || snapshot.leave_request_id || ':'
    || snapshot.approval_cycle || ':' || snapshot.allowance_month,
  snapshot.employee_id,
  snapshot.allowance_month,
  'request_debit',
  -sum(snapshot.minutes),
  snapshot.leave_request_id,
  snapshot.approval_cycle,
  'Backfilled from an approved excuse request'
from excuse_request_charges snapshot
join leave_requests request
  on request.id = snapshot.leave_request_id
  and request.approval_cycle = snapshot.approval_cycle
where request.status = 'approved'
group by
  snapshot.employee_id,
  snapshot.allowance_month,
  snapshot.leave_request_id,
  snapshot.approval_cycle;

update excuse_balance_accounts
set version = version + 1
where exists (
  select 1
  from excuse_balance_ledger ledger
  where ledger.employee_id = excuse_balance_accounts.employee_id
    and ledger.allowance_month = excuse_balance_accounts.allowance_month
    and ledger.entry_type = 'request_debit'
    and ledger.note = 'Backfilled from an approved excuse request'
);
