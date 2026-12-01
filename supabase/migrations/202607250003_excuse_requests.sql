-- Structured, timed excuse requests share the existing request lifecycle,
-- approvals, audit history, and notification outbox with leave requests.

alter table public.leave_requests
add column request_kind text not null default 'leave';

alter table public.leave_requests
add column replacement_availability text;

alter table public.leave_requests
add column replacement_details text;

alter table public.leave_requests
add constraint leave_requests_request_kind_check
check (request_kind in ('leave', 'excuse'));

alter table public.leave_requests
add constraint leave_requests_replacement_availability_check
check (
  replacement_availability is null
  or replacement_availability in ('yes', 'no', 'other')
);

alter table public.leave_requests
add constraint leave_requests_replacement_details_length
check (
  replacement_details is null
  or length(btrim(replacement_details)) between 1 and 500
);

alter table public.leave_requests
add constraint leave_requests_excuse_shape_check
check (
  (
    request_kind = 'leave'
    and leave_type_code not in (
      'excuse_30_minutes',
      'excuse_60_minutes',
      'excuse_90_minutes',
      'excuse_120_minutes'
    )
    and replacement_availability is null
    and replacement_details is null
  )
  or
  (
    request_kind = 'excuse'
    and start_date = end_date
    and start_time is not null
    and end_time is not null
    and (
      (
        leave_type_code = 'excuse_30_minutes'
        and end_time - start_time = interval '30 minutes'
      )
      or (
        leave_type_code = 'excuse_60_minutes'
        and end_time - start_time = interval '60 minutes'
      )
      or (
        leave_type_code = 'excuse_90_minutes'
        and end_time - start_time = interval '90 minutes'
      )
      or (
        leave_type_code = 'excuse_120_minutes'
        and end_time - start_time = interval '120 minutes'
      )
    )
    and replacement_availability in ('yes', 'no', 'other')
    and (
      (
        replacement_availability = 'other'
        and replacement_details is not null
        and btrim(replacement_details) <> ''
      )
      or (
        replacement_availability in ('yes', 'no')
        and replacement_details is null
      )
    )
  )
);

create index leave_requests_kind_status_date_idx
  on public.leave_requests (request_kind, status, start_date);

insert into public.leave_types (
  code,
  name,
  timing_mode,
  duration_minutes,
  time_anchor,
  display_order
) values
  (
    'excuse_30_minutes',
    '30-Minute Excuse',
    'timed',
    30,
    'none',
    60
  ),
  (
    'excuse_60_minutes',
    '60-Minute Excuse',
    'timed',
    60,
    'none',
    70
  ),
  (
    'excuse_90_minutes',
    '90-Minute Excuse',
    'timed',
    90,
    'none',
    80
  ),
  (
    'excuse_120_minutes',
    '120-Minute Excuse',
    'timed',
    120,
    'none',
    90
  );

insert into public.leave_categories (
  code,
  name,
  color,
  max_away_per_day,
  max_days_per_request,
  display_order
) values (
  'excuse',
  'Excuse',
  '#0d9488',
  4,
  1,
  70
);
