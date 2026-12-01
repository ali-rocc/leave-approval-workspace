-- Notify directors immediately when an employee submits a request, while
-- preserving the workflow actor and its authorization rules.
--
-- In the two-stage workflow the director notification is informational until
-- the assigned manager approves. In direct mode directors already have the
-- same decision permission as managers, so their initial notifications remain
-- actionable manager_review jobs.

alter table public.notification_outbox
  drop constraint if exists notification_outbox_event_type_check;

alter table public.notification_outbox
  add constraint notification_outbox_event_type_check check (
    event_type in (
      'manager_review',
      'director_review',
      'unassigned_request',
      'director_submission_notice'
    )
  );

create or replace function public.enqueue_initial_request_review()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  recipient public.users%rowtype;
  selected_recipient_id text;
begin
  if new.status <> 'pending' then
    return new;
  end if;

  if new.approval_mode = 'supervisor_then_director' then
    if new.assigned_manager_user_id is not null then
      select * into recipient
      from public.users
      where id = new.assigned_manager_user_id
        and role = 'manager'
        and is_active is true;

      if found then
        perform public.enqueue_request_notification(
          format('manager:%s:%s:%s', new.id, new.approval_cycle, recipient.id),
          'manager_review',
          new,
          recipient
        );

        -- Directors can see that a request entered the queue immediately, but
        -- they do not receive an actionable final-review link until the
        -- assigned manager approves it.
        for recipient in
          select * from public.users
          where role = 'director' and is_active is true
          order by id
        loop
          perform public.enqueue_request_notification(
            format(
              'director-submission:%s:%s:%s',
              new.id,
              new.approval_cycle,
              recipient.id
            ),
            'director_submission_notice',
            new,
            recipient
          );
        end loop;
        return new;
      end if;
    end if;

    -- An unassigned request already needs immediate director action. Keep one
    -- actionable email per director instead of sending a duplicate FYI.
    for recipient in
      select * from public.users
      where role = 'director' and is_active is true
      order by id
    loop
      perform public.enqueue_request_notification(
        format('unassigned:%s:%s:%s', new.id, new.approval_cycle, recipient.id),
        'unassigned_request',
        new,
        recipient
      );
    end loop;
    return new;
  end if;

  -- Direct mode: notify the account selected in the form and every active
  -- director. A selected director is excluded from the loop so that account
  -- receives exactly one job.
  recipient := null;
  selected_recipient_id := null;
  if new.supervisor_email is not null then
    select * into recipient
    from public.users
    where lower(email) = lower(trim(new.supervisor_email))
      and role in ('manager', 'director')
      and is_active is true
    order by case role when 'manager' then 0 else 1 end, id
    limit 1;
  end if;

  if recipient.id is not null then
    selected_recipient_id := recipient.id;
    perform public.enqueue_request_notification(
      format('direct:%s:%s:%s', new.id, new.approval_cycle, recipient.id),
      'manager_review',
      new,
      recipient
    );
  end if;

  for recipient in
    select * from public.users
    where role = 'director'
      and is_active is true
      and (selected_recipient_id is null or id <> selected_recipient_id)
    order by id
  loop
    perform public.enqueue_request_notification(
      format('direct:%s:%s:%s', new.id, new.approval_cycle, recipient.id),
      'manager_review',
      new,
      recipient
    );
  end loop;

  return new;
end;
$$;

create or replace function public.notification_is_current(
  p_job public.notification_outbox
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1
    from public.leave_requests request
    join public.users recipient on recipient.id = p_job.recipient_user_id
    where request.id = p_job.leave_request_id
      and request.status = 'pending'
      and request.approval_cycle = p_job.approval_cycle
      and request.version = p_job.request_version
      and recipient.is_active is true
      and lower(recipient.email) = lower(p_job.recipient_email)
      and (
        (
          p_job.event_type = 'manager_review'
          and (
            (
              request.approval_mode = 'manager_one_step'
              and recipient.role in ('manager', 'director')
            )
            or (
              request.approval_mode = 'supervisor_then_director'
              and recipient.role = 'manager'
              and request.assigned_manager_user_id = recipient.id
              and not exists (
                select 1 from public.approval_actions action
                where action.leave_request_id = request.id
                  and action.approval_cycle = request.approval_cycle
                  and action.stage = 'supervisor_review'
                  and action.action = 'approve'
              )
            )
          )
        )
        or (
          p_job.event_type = 'director_submission_notice'
          and request.approval_mode = 'supervisor_then_director'
          and recipient.role = 'director'
          and exists (
            select 1 from public.users assigned
            where assigned.id = request.assigned_manager_user_id
              and assigned.role = 'manager'
              and assigned.is_active is true
          )
          and not exists (
            select 1 from public.approval_actions action
            where action.leave_request_id = request.id
              and action.approval_cycle = request.approval_cycle
              and action.stage = 'supervisor_review'
              and action.action = 'approve'
          )
        )
        or (
          p_job.event_type = 'director_review'
          and request.approval_mode = 'supervisor_then_director'
          and recipient.role = 'director'
          and exists (
            select 1 from public.approval_actions action
            where action.leave_request_id = request.id
              and action.approval_cycle = request.approval_cycle
              and action.stage = 'supervisor_review'
              and action.action = 'approve'
          )
        )
        or (
          p_job.event_type = 'unassigned_request'
          and request.approval_mode = 'supervisor_then_director'
          and not exists (
            select 1 from public.users assigned
            where assigned.id = request.assigned_manager_user_id
              and assigned.role = 'manager'
              and assigned.is_active is true
          )
          and recipient.role = 'director'
          and not exists (
            select 1 from public.approval_actions action
            where action.leave_request_id = request.id
              and action.approval_cycle = request.approval_cycle
              and action.stage = 'supervisor_review'
              and action.action = 'approve'
          )
        )
      )
  );
$$;

revoke all on function public.enqueue_initial_request_review()
  from public, anon, authenticated;
revoke all on function public.notification_is_current(public.notification_outbox)
  from public, anon, authenticated;
