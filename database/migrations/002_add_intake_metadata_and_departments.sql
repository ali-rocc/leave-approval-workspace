alter table leave_requests
add column leave_category text
check (leave_category is null or length(trim(leave_category)) between 1 and 100);

alter table leave_requests
add column document_url text
check (document_url is null or length(document_url) <= 2048);

insert into departments (code, name) values
  ('doctors', 'Doctors'),
  ('nursing', 'Nursing'),
  ('radiology', 'Radiology'),
  ('sterilization', 'Sterilization'),
  ('laboratory', 'Laboratory'),
  ('reception', 'Reception');
