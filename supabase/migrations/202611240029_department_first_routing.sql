-- Apply department ownership consistently to new requests, including trusted
-- database-side inserts. Existing decisions and explicit reassignments remain.
create or replace function public.resolve_new_request_manager()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare department_manager text;
begin
  select manager.id into department_manager
  from public.department_manager_assignments assignment
  join public.users manager on manager.id = assignment.manager_user_id
  where assignment.department_code = new.department_code
    and manager.role = 'manager' and manager.is_active is true;
  if department_manager is not null then
    new.assigned_manager_user_id := department_manager;
    return new;
  end if;
  if new.assigned_manager_user_id is not null and exists (
    select 1 from public.users where id = new.assigned_manager_user_id
      and role = 'manager' and is_active is true
  ) then return new; end if;
  new.assigned_manager_user_id := null;
  select id into new.assigned_manager_user_id from public.users
  where lower(email) = lower(trim(new.supervisor_email))
    and role = 'manager' and is_active is true
  order by id limit 1;
  return new;
end;
$$;
