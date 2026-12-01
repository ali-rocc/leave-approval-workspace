#!/bin/sh
set -eu

database_url="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB}"
export PGPASSWORD="${POSTGRES_PASSWORD}"

psql "$database_url" -v ON_ERROR_STOP=1 <<'SQL'
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin bypassrls;
  end if;
end
$$;

create table if not exists public.docker_schema_migrations (
  version text primary key,
  checksum text not null,
  applied_at timestamptz not null default now()
);
SQL

for migration in /migrations/*.sql; do
  version="$(basename "$migration")"
  checksum="$(sha256sum "$migration" | cut -d ' ' -f 1)"
  applied_checksum="$(psql "$database_url" -At -v ON_ERROR_STOP=1 -c "select checksum from public.docker_schema_migrations where version = '$version'")"

  if [ -n "$applied_checksum" ]; then
    if [ "$applied_checksum" != "$checksum" ]; then
      echo "Migration checksum changed after it was applied: $version" >&2
      exit 1
    fi
    echo "Already applied: $version"
    continue
  fi

  echo "Applying: $version"
  psql "$database_url" \
    -v ON_ERROR_STOP=1 \
    --single-transaction \
    -f "$migration" \
    -c "insert into public.docker_schema_migrations (version, checksum) values ('$version', '$checksum')"
done
