-- SQLite parity for structured excuse requests used by the local repository
-- test suite. Runtime production data is stored in Supabase Postgres.

alter table leave_requests
add column request_kind text not null default 'leave'
check (request_kind in ('leave', 'excuse'));

alter table leave_requests
add column replacement_availability text
check (
  replacement_availability is null
  or replacement_availability in ('yes', 'no', 'other')
);

alter table leave_requests
add column replacement_details text
check (
  replacement_details is null
  or length(trim(replacement_details)) between 1 and 500
);

create trigger leave_requests_validate_excuse_insert
before insert on leave_requests
for each row
begin
  select raise(abort, 'invalid excuse request shape')
  where not (
    (
      new.request_kind = 'leave'
      and new.leave_type_code not in (
        'excuse_30_minutes',
        'excuse_60_minutes',
        'excuse_90_minutes',
        'excuse_120_minutes'
      )
      and new.replacement_availability is null
      and new.replacement_details is null
    )
    or
    (
      new.request_kind = 'excuse'
      and new.start_date = new.end_date
      and new.start_time is not null
      and new.end_time is not null
      and (
        (
          new.leave_type_code = 'excuse_30_minutes'
          and (
            cast(substr(new.end_time, 1, 2) as integer) * 60
            + cast(substr(new.end_time, 4, 2) as integer)
          ) - (
            cast(substr(new.start_time, 1, 2) as integer) * 60
            + cast(substr(new.start_time, 4, 2) as integer)
          ) = 30
        )
        or (
          new.leave_type_code = 'excuse_60_minutes'
          and (
            cast(substr(new.end_time, 1, 2) as integer) * 60
            + cast(substr(new.end_time, 4, 2) as integer)
          ) - (
            cast(substr(new.start_time, 1, 2) as integer) * 60
            + cast(substr(new.start_time, 4, 2) as integer)
          ) = 60
        )
        or (
          new.leave_type_code = 'excuse_90_minutes'
          and (
            cast(substr(new.end_time, 1, 2) as integer) * 60
            + cast(substr(new.end_time, 4, 2) as integer)
          ) - (
            cast(substr(new.start_time, 1, 2) as integer) * 60
            + cast(substr(new.start_time, 4, 2) as integer)
          ) = 90
        )
        or (
          new.leave_type_code = 'excuse_120_minutes'
          and (
            cast(substr(new.end_time, 1, 2) as integer) * 60
            + cast(substr(new.end_time, 4, 2) as integer)
          ) - (
            cast(substr(new.start_time, 1, 2) as integer) * 60
            + cast(substr(new.start_time, 4, 2) as integer)
          ) = 120
        )
      )
      and new.replacement_availability in ('yes', 'no', 'other')
      and (
        (
          new.replacement_availability = 'other'
          and new.replacement_details is not null
          and trim(new.replacement_details) <> ''
        )
        or (
          new.replacement_availability in ('yes', 'no')
          and new.replacement_details is null
        )
      )
    )
  );
end;

create trigger leave_requests_validate_excuse_update
before update of
  request_kind,
  leave_type_code,
  start_date,
  end_date,
  start_time,
  end_time,
  replacement_availability,
  replacement_details
on leave_requests
for each row
begin
  select raise(abort, 'invalid excuse request shape')
  where not (
    (
      new.request_kind = 'leave'
      and new.leave_type_code not in (
        'excuse_30_minutes',
        'excuse_60_minutes',
        'excuse_90_minutes',
        'excuse_120_minutes'
      )
      and new.replacement_availability is null
      and new.replacement_details is null
    )
    or
    (
      new.request_kind = 'excuse'
      and new.start_date = new.end_date
      and new.start_time is not null
      and new.end_time is not null
      and (
        (
          new.leave_type_code = 'excuse_30_minutes'
          and (
            cast(substr(new.end_time, 1, 2) as integer) * 60
            + cast(substr(new.end_time, 4, 2) as integer)
          ) - (
            cast(substr(new.start_time, 1, 2) as integer) * 60
            + cast(substr(new.start_time, 4, 2) as integer)
          ) = 30
        )
        or (
          new.leave_type_code = 'excuse_60_minutes'
          and (
            cast(substr(new.end_time, 1, 2) as integer) * 60
            + cast(substr(new.end_time, 4, 2) as integer)
          ) - (
            cast(substr(new.start_time, 1, 2) as integer) * 60
            + cast(substr(new.start_time, 4, 2) as integer)
          ) = 60
        )
        or (
          new.leave_type_code = 'excuse_90_minutes'
          and (
            cast(substr(new.end_time, 1, 2) as integer) * 60
            + cast(substr(new.end_time, 4, 2) as integer)
          ) - (
            cast(substr(new.start_time, 1, 2) as integer) * 60
            + cast(substr(new.start_time, 4, 2) as integer)
          ) = 90
        )
        or (
          new.leave_type_code = 'excuse_120_minutes'
          and (
            cast(substr(new.end_time, 1, 2) as integer) * 60
            + cast(substr(new.end_time, 4, 2) as integer)
          ) - (
            cast(substr(new.start_time, 1, 2) as integer) * 60
            + cast(substr(new.start_time, 4, 2) as integer)
          ) = 120
        )
      )
      and new.replacement_availability in ('yes', 'no', 'other')
      and (
        (
          new.replacement_availability = 'other'
          and new.replacement_details is not null
          and trim(new.replacement_details) <> ''
        )
        or (
          new.replacement_availability in ('yes', 'no')
          and new.replacement_details is null
        )
      )
    )
  );
end;

create index leave_requests_kind_status_date_idx
  on leave_requests (request_kind, status, start_date);

insert into leave_types (
  code,
  name,
  timing_mode,
  duration_minutes,
  time_anchor,
  display_order
) values
  ('excuse_30_minutes', '30-Minute Excuse', 'timed', 30, 'none', 60),
  ('excuse_60_minutes', '60-Minute Excuse', 'timed', 60, 'none', 70),
  ('excuse_90_minutes', '90-Minute Excuse', 'timed', 90, 'none', 80),
  ('excuse_120_minutes', '120-Minute Excuse', 'timed', 120, 'none', 90);

insert into leave_categories (
  code,
  name,
  color,
  max_away_per_day,
  max_days_per_request,
  display_order
) values ('excuse', 'Excuse', '#0d9488', 4, 1, 70);
