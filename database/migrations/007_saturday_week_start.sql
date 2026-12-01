drop trigger calendar_preferences_set_updated_at;

alter table calendar_preferences
rename to calendar_preferences_before_saturday_week;

create table calendar_preferences (
  id integer primary key not null check (id = 1),
  clinic_name text not null,
  week_starts_on integer not null default 6 check (week_starts_on in (0, 1, 6)),
  highlight_friday integer not null default 1 check (highlight_friday in (0, 1)),
  count_pending_toward_limits integer not null default 1
    check (count_pending_toward_limits in (0, 1)),
  compact_events integer not null default 0 check (compact_events in (0, 1)),
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  constraint calendar_preferences_clinic_name_not_blank check (trim(clinic_name) <> '')
) strict;

insert into calendar_preferences (
  id,
  clinic_name,
  week_starts_on,
  highlight_friday,
  count_pending_toward_limits,
  compact_events,
  updated_at
)
select
  id,
  clinic_name,
  6,
  highlight_friday,
  count_pending_toward_limits,
  compact_events,
  updated_at
from calendar_preferences_before_saturday_week;

drop table calendar_preferences_before_saturday_week;

create trigger calendar_preferences_set_updated_at
after update on calendar_preferences
for each row
when new.updated_at = old.updated_at
begin
  update calendar_preferences
  set updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where id = new.id;
end;
