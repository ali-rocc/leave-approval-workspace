import fs from "node:fs";
import postgres from "postgres";
import { randomBytes, scryptSync } from "node:crypto";

if (!process.env.POSTGRES_PASSWORD || !process.env.DOCKER_ADMIN_PASSWORD)
  throw new Error("Use --env-file=.env.development");
const sql = postgres(
  `postgresql://leave_calendar:${encodeURIComponent(process.env.POSTGRES_PASSWORD)}@127.0.0.1:54322/leave_calendar`,
  { max: 1 },
);
try {
  for (const [id, role, displayName] of [
    ["dev-director", "director", "Local Director"],
    ["dev-supervisor", "manager", "Local Supervisor"],
    ["dev-hr", "hr_manager", "Local HR"],
    ["dev-viewer", "viewer", "Local Viewer"],
  ]) {
    const salt = randomBytes(16);
    const hash = scryptSync(process.env.DOCKER_ADMIN_PASSWORD, salt, 64);
    const email = id.slice(4) + "@local.test";
    await sql`insert into public.users (id,email,display_name,role,password_hash,password_salt,must_change_password,is_active,password_changed_at)
      values (${id},${email},${displayName},${role},${hash.toString("base64url")},${salt.toString("base64url")},false,true,now()) on conflict do nothing`;
  }
  // These synthetic accounts are for unattended local smoke tests only.
  await sql`update public.users set must_change_password=false where email in ('director@local.test','supervisor@local.test','hr@local.test','viewer@local.test')`;
  const [manager] =
    await sql`select id from public.users where email='supervisor@local.test'`;
  await sql`update public.department_manager_assignments set manager_user_id=${manager.id} where department_code='nursing' and manager_user_id is null`;
  await sql`insert into public.employees (id,display_name,email,department_code) values ('dev-applicant','Local Sample Applicant','applicant@local.test','nursing') on conflict (id) do nothing`;
  await sql`insert into public.intake_sources (id,name,spreadsheet_id,worksheet_id,source_kind,first_row,next_row)
    values ('local-fixtures','Local synthetic submissions','local-fixtures','0','unified',2,2) on conflict (id) do nothing`;
  fs.mkdirSync(".local-development", { recursive: true });
  fs.writeFileSync(
    ".local-development/login.txt",
    `Local app accounts: director@local.test, hr@local.test, supervisor@local.test, viewer@local.test\nPassword for seeded accounts: ${process.env.DOCKER_ADMIN_PASSWORD}\nThese accounts only exist in the isolated development database.\n`,
  );
  console.log(
    "Seeded local staff, sample employee and synthetic source. Login details: .local-development/login.txt",
  );
} finally {
  await sql.end();
}
