alter table department_limits
add column color text not null default '#64748b'
check (
  length(color) = 7
  and substr(color, 1, 1) = '#'
  and lower(substr(color, 2)) not glob '*[^a-f0-9]*'
);

update department_limits set color = '#4f46e5' where department_code = 'doctors';
update department_limits set color = '#059669' where department_code = 'nursing';
update department_limits set color = '#7c3aed' where department_code = 'radiology';
update department_limits set color = '#d97706' where department_code = 'sterilization';
update department_limits set color = '#0891b2' where department_code = 'laboratory';
update department_limits set color = '#db2777' where department_code = 'reception';
