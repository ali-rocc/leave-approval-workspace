-- Synthetic alias coverage for the placeholder doctor directory.

insert into doctor_aliases (normalized_alias, doctor_code) values
  ('sample alpha', 'sample_alpha'),
  ('dr sample alpha', 'sample_alpha'),
  ('doctor alpha', 'sample_alpha'),
  ('sample alfa', 'sample_alpha'),
  ('sample bravo', 'sample_bravo'),
  ('dr sample bravo', 'sample_bravo'),
  ('doctor bravo', 'sample_bravo'),
  ('sample charlie', 'sample_charlie'),
  ('dr sample charlie', 'sample_charlie'),
  ('doctor charlie', 'sample_charlie'),
  ('sample delta', 'sample_delta'),
  ('dr sample delta', 'sample_delta'),
  ('doctor delta', 'sample_delta'),
  ('sample echo', 'sample_echo'),
  ('dr sample echo', 'sample_echo'),
  ('doctor echo', 'sample_echo'),
  ('sample foxtrot', 'sample_foxtrot'),
  ('dr sample foxtrot', 'sample_foxtrot'),
  ('doctor foxtrot', 'sample_foxtrot'),
  ('sample golf', 'sample_golf'),
  ('dr sample golf', 'sample_golf'),
  ('doctor golf', 'sample_golf'),
  ('sample hotel', 'sample_hotel'),
  ('dr sample hotel', 'sample_hotel'),
  ('doctor hotel', 'sample_hotel')
on conflict (normalized_alias) do update set
  doctor_code = excluded.doctor_code;
