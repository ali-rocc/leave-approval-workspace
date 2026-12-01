-- Record current employee email changes without modifying the immutable email
-- captured on any existing leave or excuse request.

alter table public.employees
alter column email set not null;

alter table public.employee_roster_actions
drop constraint employee_roster_actions_action;

alter table public.employee_roster_actions
add constraint employee_roster_actions_action check (
  action in ('create', 'archive', 'restore', 'update')
);

comment on column public.employees.email is
  'Current normalized personal email. Existing leave_requests.employee_email values remain submission snapshots.';
