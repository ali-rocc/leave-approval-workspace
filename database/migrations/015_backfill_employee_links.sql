with normalized_doctor_requests as (
  select
    id,
    case
      when lower(trim(employee_name)) like 'doctor %'
        then trim(substr(lower(trim(employee_name)), 8))
      when lower(trim(employee_name)) like 'dr. %'
        then trim(substr(lower(trim(employee_name)), 5))
      when lower(trim(employee_name)) like 'dr %'
        then trim(substr(lower(trim(employee_name)), 4))
      else lower(trim(employee_name))
    end as normalized_name
  from leave_requests
  where employee_id is null and department_code = 'doctors'
), unique_full_name_matches as (
  select request.id, min(doctor.employee_id) as employee_id
  from normalized_doctor_requests request
  join doctor_aliases alias
    on alias.normalized_alias = request.normalized_name
  join doctors doctor on doctor.code = alias.doctor_code
  where doctor.employee_id is not null
  group by request.id
  having count(distinct doctor.employee_id) = 1
)
update leave_requests
set employee_id = (
  select match.employee_id
  from unique_full_name_matches match
  where match.id = leave_requests.id
)
where id in (select id from unique_full_name_matches);

with normalized_doctor_requests as (
  select
    id,
    case
      when lower(trim(employee_name)) like 'doctor %'
        then trim(substr(lower(trim(employee_name)), 8))
      when lower(trim(employee_name)) like 'dr. %'
        then trim(substr(lower(trim(employee_name)), 5))
      when lower(trim(employee_name)) like 'dr %'
        then trim(substr(lower(trim(employee_name)), 4))
      else lower(trim(employee_name))
    end as normalized_name
  from leave_requests
  where employee_id is null and department_code = 'doctors'
), unique_first_name_matches as (
  select request.id, min(doctor.employee_id) as employee_id
  from normalized_doctor_requests request
  join doctor_aliases alias
    on (
      case
        when instr(alias.normalized_alias, ' ') = 0
          then alias.normalized_alias
        else substr(
          alias.normalized_alias,
          1,
          instr(alias.normalized_alias, ' ') - 1
        )
      end
    ) = request.normalized_name
  join doctors doctor on doctor.code = alias.doctor_code
  where doctor.employee_id is not null
    and request.normalized_name <> ''
    and instr(request.normalized_name, ' ') = 0
  group by request.id
  having count(distinct doctor.employee_id) = 1
)
update leave_requests
set employee_id = (
  select match.employee_id
  from unique_first_name_matches match
  where match.id = leave_requests.id
)
where id in (select id from unique_first_name_matches);
