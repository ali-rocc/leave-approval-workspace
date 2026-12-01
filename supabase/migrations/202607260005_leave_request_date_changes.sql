-- Immutable audit records for director corrections to leave-request dates.
-- Every correction creates a new approval cycle. Annual-leave snapshots and
-- accounting entries from prior revisions are therefore never rewritten.

create table public.leave_request_date_changes (
  id text primary key default gen_random_uuid()::text,
  leave_request_id text not null
    references public.leave_requests(id) on delete restrict,
  previous_approval_cycle integer not null,
  new_approval_cycle integer not null,
  previous_start_date date not null,
  previous_end_date date not null,
  new_start_date date not null,
  new_end_date date not null,
  request_status text not null,
  actor_user_id text not null
    references public.users(id) on delete restrict,
  note text not null,
  created_at timestamptz not null default now(),
  constraint leave_request_date_changes_previous_cycle_positive check (
    previous_approval_cycle >= 1
  ),
  constraint leave_request_date_changes_new_cycle_check check (
    new_approval_cycle = previous_approval_cycle + 1
  ),
  constraint leave_request_date_changes_previous_date_order check (
    previous_start_date <= previous_end_date
  ),
  constraint leave_request_date_changes_new_date_order check (
    new_start_date <= new_end_date
  ),
  constraint leave_request_date_changes_changed check (
    previous_start_date <> new_start_date
    or previous_end_date <> new_end_date
  ),
  constraint leave_request_date_changes_status_check check (
    request_status in ('pending', 'approved', 'rejected', 'cancelled')
  ),
  constraint leave_request_date_changes_note_not_blank check (
    btrim(note) <> ''
  )
);

create index leave_request_date_changes_request_idx
  on public.leave_request_date_changes (leave_request_id, created_at, id);

create trigger leave_request_date_changes_immutable_update
before update on public.leave_request_date_changes
for each row execute function public.prevent_immutable_change();

create trigger leave_request_date_changes_immutable_delete
before delete on public.leave_request_date_changes
for each row execute function public.prevent_immutable_change();

-- A pending amendment starts a fresh approval cycle. Queue the first reviewer
-- again so the previous cycle's now-stale notification is not the only email.
create function public.enqueue_date_change_review()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  request_row public.leave_requests%rowtype;
  recipient public.users%rowtype;
begin
  select * into request_row
  from public.leave_requests
  where id = new.leave_request_id;

  if not found or request_row.status <> 'pending' then
    return new;
  end if;

  if request_row.approval_mode = 'supervisor_then_director' then
    if request_row.assigned_manager_user_id is not null then
      select * into recipient
      from public.users
      where id = request_row.assigned_manager_user_id
        and role = 'manager'
        and is_active is true;

      if found then
        perform public.enqueue_request_notification(
          format('date-change-manager:%s:%s', new.id, recipient.id),
          'manager_review',
          request_row,
          recipient
        );
        return new;
      end if;
    end if;

    for recipient in
      select * from public.users
      where role = 'director' and is_active is true
      order by id
    loop
      perform public.enqueue_request_notification(
        format('date-change-unassigned:%s:%s', new.id, recipient.id),
        'unassigned_request',
        request_row,
        recipient
      );
    end loop;
    return new;
  end if;

  recipient := null;
  if request_row.supervisor_email is not null then
    select * into recipient
    from public.users
    where lower(email) = lower(trim(request_row.supervisor_email))
      and role in ('manager', 'director')
      and is_active is true
    order by case role when 'manager' then 0 else 1 end, id
    limit 1;
  end if;

  if recipient.id is not null then
    perform public.enqueue_request_notification(
      format('date-change-direct:%s:%s', new.id, recipient.id),
      'manager_review',
      request_row,
      recipient
    );
  else
    for recipient in
      select * from public.users
      where role = 'director' and is_active is true
      order by id
    loop
      perform public.enqueue_request_notification(
        format('date-change-director:%s:%s', new.id, recipient.id),
        'manager_review',
        request_row,
        recipient
      );
    end loop;
  end if;

  return new;
end;
$$;

create trigger leave_request_date_changes_enqueue_review
after insert on public.leave_request_date_changes
for each row execute function public.enqueue_date_change_review();

alter table public.leave_request_date_changes enable row level security;

revoke all on function public.enqueue_date_change_review()
  from public, anon, authenticated;
