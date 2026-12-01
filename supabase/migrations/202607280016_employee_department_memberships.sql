-- Employees normally have one primary department, while a small number of
-- cross-functional employees need to count and resolve in more than one.

insert into public.departments (code, name, is_active) values
  ('accounting', 'Accounting', true),
  ('inventory', 'Inventory', true)
on conflict (code) do update set
  name = excluded.name,
  is_active = true;

insert into public.department_limits (
  department_code,
  max_away_per_day,
  warning_at,
  color,
  staff_count
) values
  ('accounting', 1, 1, '#0f766e', 0),
  ('inventory', 1, 1, '#b45309', 0)
on conflict (department_code) do update set
  color = excluded.color;

create table if not exists public.employee_department_memberships (
  employee_id text not null
    references public.employees(id) on delete cascade,
  department_code text not null
    references public.departments(code) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (employee_id, department_code)
);

create index if not exists employee_department_memberships_department_idx
  on public.employee_department_memberships (department_code, employee_id);

insert into public.employee_department_memberships (
  employee_id,
  department_code
)
select id, department_code
from public.employees
on conflict (employee_id, department_code) do nothing;

create or replace function public.ensure_employee_primary_department_membership()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.employee_department_memberships (
    employee_id,
    department_code
  ) values (new.id, new.department_code)
  on conflict (employee_id, department_code) do nothing;
  return new;
end;
$$;

drop trigger if exists employees_ensure_primary_department_membership
on public.employees;
create trigger employees_ensure_primary_department_membership
after insert or update of department_code on public.employees
for each row execute function public.ensure_employee_primary_department_membership();

create or replace function public.protect_employee_primary_department_membership()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if exists (
    select 1
    from public.employees employee
    where employee.id = old.employee_id
      and employee.department_code = old.department_code
  ) then
    raise exception using
      errcode = '23514',
      constraint = 'employee_primary_department_membership_required',
      message = 'An employee primary department membership cannot be removed';
  end if;
  return old;
end;
$$;

drop trigger if exists employee_department_memberships_protect_primary
on public.employee_department_memberships;
create trigger employee_department_memberships_protect_primary
before delete on public.employee_department_memberships
for each row execute function public.protect_employee_primary_department_membership();

update public.department_limits department_limit
set staff_count = (
  select count(*)::integer
  from public.employee_department_memberships membership
  join public.employees employee on employee.id = membership.employee_id
  where membership.department_code = department_limit.department_code
    and employee.is_active is true
);

-- On a fresh installation Administration is empty and can disappear here.
-- Existing projects remove its employees through the guarded reconciliation
-- command before deleting the department.
delete from public.departments department
where department.code = 'administration'
  and not exists (
    select 1 from public.employees employee
    where employee.department_code = department.code
  );

alter table public.employee_department_memberships enable row level security;
revoke all on public.employee_department_memberships from anon, authenticated;
revoke all on function public.ensure_employee_primary_department_membership()
  from public, anon, authenticated;
revoke all on function public.protect_employee_primary_department_membership()
  from public, anon, authenticated;
