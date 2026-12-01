alter table department_limits
add column staff_count integer not null default 1
check (staff_count between 1 and 999);

update department_limits set staff_count = 25 where department_code = 'doctors';
update department_limits set staff_count = 13 where department_code = 'nursing';
update department_limits set staff_count = 1 where department_code = 'radiology';
update department_limits set staff_count = 2 where department_code = 'sterilization';
update department_limits set staff_count = 4 where department_code = 'laboratory';
update department_limits set staff_count = 6 where department_code = 'reception';
