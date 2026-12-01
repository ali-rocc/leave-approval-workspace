alter table employees
add column birth_date text
  check (
    birth_date is null
    or (
      birth_date glob '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
      and date(birth_date) = birth_date
      and birth_date between '1900-01-01' and '9999-12-31'
    )
  );
