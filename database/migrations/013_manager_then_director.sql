-- The clinic's two-stage option now uses strict manager review followed by
-- director approval. Keep the existing storage enum for backwards
-- compatibility and safely assign a sole active manager to in-progress
-- requests. Completed requests retain their original audit history.

update leave_requests
set assigned_manager_user_id = (
  select id from users
  where role = 'manager' and is_active = 1
  order by created_at, id
  limit 1
)
where approval_mode = 'supervisor_then_director'
  and status = 'pending'
  and assigned_manager_user_id is null
  and not exists (
    select 1 from approval_actions approval
    where approval.leave_request_id = leave_requests.id
      and approval.approval_cycle = leave_requests.approval_cycle
      and approval.stage = 'supervisor_review'
      and approval.action = 'approve'
  )
  and (
    select count(*) from users
    where role = 'manager' and is_active = 1
  ) = 1;
