import postgres from "postgres";
import { spawnSync } from "node:child_process";
if (!process.env.POSTGRES_PASSWORD)
  throw new Error("Run with --env-file=.env.development");
const base = `postgresql://leave_calendar:${encodeURIComponent(process.env.POSTGRES_PASSWORD)}@127.0.0.1:54322/`;
const sql = postgres(base + "leave_calendar", { max: 1 });
try {
  if (
    !(await sql`select 1 from pg_database where datname = 'intake_smoke'`)
      .length
  )
    await sql.unsafe("create database intake_smoke");
  if (
    !(await sql`select 1 from pg_database where datname = 'leave_smoke'`).length
  )
    await sql.unsafe("create database leave_smoke");
  if (
    !(
      await sql`select 1 from pg_database where datname = 'service_leave_smoke'`
    ).length
  )
    await sql.unsafe("create database service_leave_smoke");
} finally {
  await sql.end();
}
const result = spawnSync(
  process.execPath,
  [
    "node_modules/vitest/vitest.mjs",
    "run",
    "src/lib/database/intake.integration.test.ts",
    "src/lib/database/postgres-runtime.integration.test.ts",
    "src/lib/database/service-leave.integration.test.ts",
    "src/lib/domain/intake.test.ts",
    "src/lib/integrations/intake-handler.test.ts",
  ],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      INTAKE_TEST_DATABASE_URL: base + "intake_smoke",
      SUPABASE_SMOKE_DATABASE_URL: base + "leave_smoke",
      SERVICE_LEAVE_TEST_DATABASE_URL: base + "service_leave_smoke",
    },
  },
);
process.exitCode = result.status ?? 1;
