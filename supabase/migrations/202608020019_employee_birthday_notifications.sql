-- Store optional employee birthdates and enqueue a private, age-free birthday
-- greeting once per Riyadh calendar year through the existing durable outbox.

alter table public.employees
  add column birth_date date;

alter table public.employees
  add constraint employees_birth_date_reasonable check (
    birth_date is null or birth_date >= date '1900-01-01'
  );

create or replace function public.validate_employee_birth_date()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.birth_date is not null
    and new.birth_date > (now() at time zone 'Asia/Riyadh')::date
  then
    raise exception using
      errcode = '23514',
      message = 'employee_birth_date_future';
  end if;
  return new;
end;
$$;

create trigger employees_validate_birth_date
before insert or update of birth_date on public.employees
for each row execute function public.validate_employee_birth_date();

alter table public.notification_outbox
  add column birthday_employee_id text
    references public.employees(id) on delete cascade,
  add column birthday_year integer;

alter table public.notification_outbox
  add constraint notification_outbox_birthday_year_check check (
    birthday_year is null or birthday_year between 2000 and 9999
  );

create index notification_outbox_birthday_employee_idx
  on public.notification_outbox (birthday_employee_id, birthday_year);

alter table public.notification_outbox
  drop constraint if exists notification_outbox_event_type_check;

alter table public.notification_outbox
  add constraint notification_outbox_event_type_check check (
    event_type in (
      'manager_review',
      'director_review',
      'unassigned_request',
      'director_submission_notice',
      'employee_receipt',
      'employee_approved',
      'employee_rejected',
      'employee_cancelled',
      'employee_birthday',
      'account_email_verification',
      'account_email_changed_alert'
    )
  );

alter table public.notification_outbox
  drop constraint if exists notification_outbox_subject_check;

alter table public.notification_outbox
  add constraint notification_outbox_subject_check check (
    (
      leave_request_id is not null
      and email_change_request_id is null
      and approval_action_id is null
      and birthday_employee_id is null
      and birthday_year is null
      and approval_cycle is not null
      and request_version is not null
      and event_type in (
        'manager_review',
        'director_review',
        'unassigned_request',
        'director_submission_notice',
        'employee_receipt'
      )
    )
    or
    (
      leave_request_id is not null
      and email_change_request_id is null
      and approval_action_id is not null
      and birthday_employee_id is null
      and birthday_year is null
      and approval_cycle is not null
      and request_version is not null
      and event_type in (
        'employee_approved',
        'employee_rejected',
        'employee_cancelled'
      )
    )
    or
    (
      leave_request_id is null
      and email_change_request_id is not null
      and approval_action_id is null
      and birthday_employee_id is null
      and birthday_year is null
      and approval_cycle is null
      and request_version is null
      and event_type in (
        'account_email_verification',
        'account_email_changed_alert'
      )
    )
    or
    (
      leave_request_id is null
      and email_change_request_id is null
      and approval_action_id is null
      and birthday_employee_id is not null
      and birthday_year is not null
      and approval_cycle is null
      and request_version is null
      and event_type = 'employee_birthday'
    )
  );

create function public.employee_birthday_matches_date(
  p_birth_date date,
  p_date date
)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select
    (
      extract(month from p_birth_date) = extract(month from p_date)
      and extract(day from p_birth_date) = extract(day from p_date)
    )
    or (
      extract(month from p_birth_date) = 2
      and extract(day from p_birth_date) = 29
      and extract(month from p_date) = 2
      and extract(day from p_date) = 28
      and extract(day from (make_date(extract(year from p_date)::integer, 3, 1) - 1)) = 28
    );
$$;

create function public.enqueue_employee_birthday_notifications()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  today_in_riyadh date := (now() at time zone 'Asia/Riyadh')::date;
  delivery_year integer := extract(year from today_in_riyadh)::integer;
  queued_count integer;
begin
  insert into public.notification_outbox (
    event_key,
    event_type,
    birthday_employee_id,
    birthday_year,
    recipient_email,
    recipient_display_name
  )
  select
    format('employee-birthday:%s:%s', employee.id, delivery_year),
    'employee_birthday',
    employee.id,
    delivery_year,
    lower(trim(employee.email)),
    employee.display_name
  from public.employees employee
  where employee.is_active is true
    and employee.email is not null
    and employee.birth_date is not null
    and public.employee_birthday_matches_date(
      employee.birth_date,
      today_in_riyadh
    )
  on conflict (event_key) do update
  set recipient_email = excluded.recipient_email,
    recipient_display_name = excluded.recipient_display_name,
    status = 'queued',
    available_at = now(),
    lease_token = null,
    lease_expires_at = null,
    last_error = null
  where notification_outbox.status in ('queued', 'cancelled')
    and notification_outbox.sent_at is null;

  get diagnostics queued_count = row_count;
  return queued_count;
end;
$$;

alter function public.notification_is_current(public.notification_outbox)
  rename to notification_is_current_without_birthdays;

create function public.notification_is_current(
  p_job public.notification_outbox
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when p_job.event_type = 'employee_birthday' then
      p_job.birthday_year = extract(
        year from (now() at time zone 'Asia/Riyadh')::date
      )::integer
      and exists (
        select 1
        from public.employees employee
        where employee.id = p_job.birthday_employee_id
          and employee.is_active is true
          and employee.email is not null
          and employee.birth_date is not null
          and lower(trim(employee.email)) = p_job.recipient_email
          and employee.display_name = p_job.recipient_display_name
          and public.employee_birthday_matches_date(
            employee.birth_date,
            (now() at time zone 'Asia/Riyadh')::date
          )
      )
    else public.notification_is_current_without_birthdays(p_job)
  end;
$$;

revoke all on function public.validate_employee_birth_date()
  from public, anon, authenticated;
revoke all on function public.employee_birthday_matches_date(date, date)
  from public, anon, authenticated;
revoke all on function public.enqueue_employee_birthday_notifications()
  from public, anon, authenticated;
revoke all on function public.notification_is_current_without_birthdays(
  public.notification_outbox
) from public, anon, authenticated;
revoke all on function public.notification_is_current(
  public.notification_outbox
) from public, anon, authenticated;

