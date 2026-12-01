-- Replace the original placeholder workspace name without overwriting a
-- director's independently customized name.
update public.calendar_preferences
set clinic_name = 'Leave Approval Workspace'
where id = 1
  and clinic_name = 'Demo Dental Workspace';
