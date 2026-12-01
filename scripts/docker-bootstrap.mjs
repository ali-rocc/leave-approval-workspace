import { randomBytes, randomUUID, scryptSync } from "node:crypto";

import postgres from "postgres";

const databaseUrl = process.env.SUPABASE_DATABASE_URL?.trim();
const email = process.env.DOCKER_ADMIN_EMAIL?.trim().toLowerCase();
const displayName = process.env.DOCKER_ADMIN_NAME?.trim();
const password = process.env.DOCKER_ADMIN_PASSWORD ?? "";

if (!databaseUrl) throw new Error("SUPABASE_DATABASE_URL is required");
const databaseHostname = new URL(databaseUrl).hostname.toLowerCase();
if (
  databaseHostname !== "postgres" &&
  process.env.DOCKER_BOOTSTRAP_REMOTE !== "true"
) {
  console.log(
    "Hosted database detected; preserving its existing accounts and skipping the local Docker director bootstrap.",
  );
  process.exit(0);
}
if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  throw new Error("DOCKER_ADMIN_EMAIL must be a valid email address");
}
if (!displayName || displayName.length > 120) {
  throw new Error("DOCKER_ADMIN_NAME must contain 1-120 characters");
}
if (password.length < 12 || password.length > 128) {
  throw new Error("DOCKER_ADMIN_PASSWORD must contain 12-128 characters");
}

const sql = postgres(databaseUrl, {
  connect_timeout: 10,
  max: 1,
  prepare: false,
  ssl: false,
});

try {
  const [existingDirector] = await sql`
    select email
    from public.users
    where role = 'director' and is_active = true
    limit 1
  `;

  if (existingDirector) {
    console.log(`Director account already exists: ${existingDirector.email}`);
    process.exitCode = 0;
  } else {
    const salt = randomBytes(16);
    const hash = scryptSync(password, salt, 64, {
      N: 16_384,
      maxmem: 64 * 1024 * 1024,
      p: 1,
      r: 8,
    });

    await sql`
      insert into public.users (
        id,
        email,
        display_name,
        role,
        password_hash,
        password_salt,
        must_change_password,
        is_active,
        password_changed_at
      ) values (
        ${randomUUID()},
        ${email},
        ${displayName},
        'director',
        ${hash.toString("base64url")},
        ${salt.toString("base64url")},
        true,
        true,
        now()
      )
    `;
    console.log(`Created the local Docker director account: ${email}`);
  }
} finally {
  await sql.end({ timeout: 5 });
}
