import path from "node:path";
import process from "node:process";
import { createHash, randomBytes, randomUUID, scryptSync } from "node:crypto";
import { domainToASCII } from "node:url";

import {
  isDisposableDomain,
  isListLoaded,
  preload,
} from "@visulima/disposable-email-domains";
import postgres from "postgres";

const projectRoot = path.resolve(import.meta.dirname, "..");

for (const fileName of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(path.join(projectRoot, fileName));
    break;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

const databaseUrl = process.env.SUPABASE_DATABASE_URL?.trim();
if (!databaseUrl) {
  throw new Error(
    "SUPABASE_DATABASE_URL is required. Copy the Supabase transaction-pooler URL into .env.local.",
  );
}

const databaseHostname = new URL(databaseUrl).hostname.toLowerCase();
const isLocalDatabase = [
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
  "host.docker.internal",
].includes(databaseHostname);

const sql = postgres(databaseUrl, {
  prepare: false,
  max: 1,
  idle_timeout: 5,
  connect_timeout: 10,
  ssl: isLocalDatabase ? false : "require",
});

function normalizeEmail(value) {
  const raw = String(value ?? "")
    .trim()
    .normalize("NFKC");
  const at = raw.lastIndexOf("@");
  const local = raw.slice(0, at).toLowerCase();
  const domain = domainToASCII(
    raw.slice(at + 1).replace(/\.$/, ""),
  ).toLowerCase();
  const email = `${local}@${domain}`;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new Error("A valid email address is required.");
  }
  return email;
}

async function assertPermanentEmail(email) {
  await preload();
  if (!isListLoaded()) {
    throw new Error(
      "Disposable-email validation could not be loaded; account creation was stopped.",
    );
  }
  const domain = email.slice(email.lastIndexOf("@") + 1);
  if (isDisposableDomain(domain)) {
    throw new Error("Temporary or disposable email addresses are not allowed.");
  }
}

function generateTemporaryPassword() {
  return randomBytes(18).toString("base64url");
}

function hashTemporaryPassword(password) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64, {
    N: 16_384,
    maxmem: 64 * 1024 * 1024,
    p: 1,
    r: 8,
  });
  return {
    passwordHash: hash.toString("base64url"),
    passwordSalt: salt.toString("base64url"),
  };
}

function throttleKey(email) {
  return createHash("sha256").update(`login:${email}`, "utf8").digest("hex");
}

async function assertAuthMigrationApplied() {
  const [row] = await sql`
    select to_regclass('public.users')::text as table_name
  `;
  if (!row?.table_name) {
    throw new Error(
      "Users table is missing. Apply the Supabase migrations first.",
    );
  }
}

function printTemporaryCredential(email, password) {
  console.log(`Account: ${email}`);
  console.log(`Temporary password (shown once): ${password}`);
  console.log("The user must change this password after signing in.");
}

async function bootstrapDirector(rawEmail, rawDisplayName) {
  const email = normalizeEmail(rawEmail);
  await assertPermanentEmail(email);
  const displayName = String(rawDisplayName ?? "").trim();
  if (!displayName || displayName.length > 120) {
    throw new Error("A display name of 1-120 characters is required.");
  }

  const temporaryPassword = generateTemporaryPassword();
  const { passwordHash, passwordSalt } =
    hashTemporaryPassword(temporaryPassword);

  await sql.begin(async (transaction) => {
    await transaction`select pg_advisory_xact_lock(74192501)`;
    const [countRow] = await transaction`
      select count(*)::integer as count
      from public.users
      where role = 'director' and is_active = true
    `;
    if (countRow?.count > 0) {
      throw new Error(
        "An active director already exists. Use the director Users screen or user:reset-password.",
      );
    }

    const [existing] = await transaction`
      select id from public.users where email = ${email} for update
    `;
    if (existing) {
      await transaction`
        update public.users
        set display_name = ${displayName}, role = 'director',
          password_hash = ${passwordHash}, password_salt = ${passwordSalt},
          must_change_password = true, is_active = true,
          password_changed_at = now(), updated_at = now()
        where id = ${existing.id}
      `;
      await transaction`
        update public.auth_sessions
        set revoked_at = now()
        where user_id = ${existing.id} and revoked_at is null
      `;
    } else {
      await transaction`
        insert into public.users (
          id, email, display_name, role, password_hash, password_salt,
          must_change_password, is_active, password_changed_at
        ) values (
          ${randomUUID()}, ${email}, ${displayName}, 'director',
          ${passwordHash}, ${passwordSalt}, true, true, now()
        )
      `;
    }
    await transaction`
      delete from public.auth_login_throttles
      where key_hash = ${throttleKey(email)}
    `;
  });

  printTemporaryCredential(email, temporaryPassword);
}

async function resetPassword(rawEmail) {
  const email = normalizeEmail(rawEmail);
  const temporaryPassword = generateTemporaryPassword();
  const { passwordHash, passwordSalt } =
    hashTemporaryPassword(temporaryPassword);

  await sql.begin(async (transaction) => {
    const [user] = await transaction`
      select id, is_active from public.users where email = ${email} for update
    `;
    if (!user) throw new Error(`No application account exists for ${email}.`);
    if (!user.is_active) {
      throw new Error(
        "Reactivate this account in the Users screen before reset.",
      );
    }
    await transaction`
      update public.users
      set password_hash = ${passwordHash}, password_salt = ${passwordSalt},
        must_change_password = true, password_changed_at = now(),
        updated_at = now()
      where id = ${user.id}
    `;
    await transaction`
      delete from public.auth_login_throttles
      where key_hash = ${throttleKey(email)}
    `;
    await transaction`
      update public.auth_sessions
      set revoked_at = now()
      where user_id = ${user.id} and revoked_at is null
    `;
  });

  printTemporaryCredential(email, temporaryPassword);
}

async function listUsers() {
  const users = await sql`
    select email, display_name, role, is_active, must_change_password,
      created_at, updated_at
    from public.users
    order by role, lower(display_name)
  `;
  console.table(users);
}

const command = process.argv[2];

try {
  await assertAuthMigrationApplied();
  if (command === "bootstrap") {
    await bootstrapDirector(process.argv[3], process.argv.slice(4).join(" "));
  } else if (command === "reset-password") {
    await resetPassword(process.argv[3]);
  } else if (command === "list") {
    await listUsers();
  } else {
    throw new Error(
      'Usage: npm run user:bootstrap -- director.alpha@example.test "Sample Director Alpha" | npm run user:reset-password -- director.alpha@example.test | npm run user:list',
    );
  }
} finally {
  await sql.end({ timeout: 5 });
}
