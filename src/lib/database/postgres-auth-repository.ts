import { createHash, randomUUID } from "node:crypto";

import { assertPermanentAccountEmail } from "@/lib/auth/account-email";
import {
  hashPassword,
  verifyPassword,
  type PasswordDigest,
} from "@/lib/auth/password";
import {
  createSessionToken,
  hashSessionToken,
  SESSION_TTL_MS,
} from "@/lib/auth/session-token";
import { UserManagementError } from "@/lib/database/management-errors";
import type {
  PostgresClient,
  PostgresTransaction,
} from "@/lib/database/postgres";
import {
  createUserInputSchema,
  updateUserInputSchema,
  type AuthSession,
  type AuthUser,
  type CreateUserInput,
  type UpdateUserInput,
  type UserRole,
} from "@/lib/domain/auth";

const LOGIN_WINDOW_MS = 15 * 60 * 1_000;
const LOGIN_BLOCK_MS = 15 * 60 * 1_000;
const MAX_FAILED_LOGINS = 5;
const DUMMY_PASSWORD_DIGEST: PasswordDigest = {
  hash: Buffer.alloc(64).toString("base64url"),
  salt: Buffer.from("leave-portal-dummy-login-salt", "utf8")
    .subarray(0, 16)
    .toString("base64url"),
};

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  role: UserRole;
  password_hash: string;
  password_salt: string;
  must_change_password: boolean;
  is_active: boolean;
}

interface SessionRow extends UserRow {
  expires_at: Date | string;
}

interface LoginThrottleRow {
  failed_attempts: number;
  window_started_at: Date | string;
  blocked_until: Date | string | null;
}

export interface PostgresIssuedAuthSession extends AuthSession {
  token: string;
}

export type PostgresAuthenticationResult =
  | { kind: "authenticated"; session: PostgresIssuedAuthSession }
  | { kind: "invalid" }
  | { kind: "throttled"; retryAfterSeconds: number };

export type PostgresChangePasswordResult =
  | { kind: "changed"; session: PostgresIssuedAuthSession }
  | { kind: "current_password_invalid" }
  | { kind: "user_unavailable" };

function asIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function mapAuthUser(row: UserRow): AuthUser {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    isActive: row.is_active,
    mustChangePassword: row.must_change_password,
  };
}

function mapAuthSession(row: SessionRow): AuthSession {
  return { user: mapAuthUser(row), expiresAt: asIso(row.expires_at) };
}

function throttleKey(email: string): string {
  return createHash("sha256")
    .update(`login:${normalizeEmail(email)}`, "utf8")
    .digest("hex");
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "23505"
  );
}

function hasConstraint(error: unknown, constraint: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "constraint_name" in error &&
    (error as { constraint_name?: string }).constraint_name === constraint
  );
}

async function credentialByEmail(
  sql: PostgresClient | PostgresTransaction,
  email: string,
): Promise<UserRow | undefined> {
  const rows = await sql<UserRow[]>`
    select id, email, display_name, role, password_hash, password_salt,
      must_change_password, is_active
    from public.users
    where email = ${normalizeEmail(email)}
    limit 1
  `;
  return rows[0];
}

async function credentialById(
  sql: PostgresClient,
  userId: string,
): Promise<UserRow | undefined> {
  const rows = await sql<UserRow[]>`
    select id, email, display_name, role, password_hash, password_salt,
      must_change_password, is_active
    from public.users
    where id = ${userId}
    limit 1
  `;
  return rows[0];
}

async function insertSession(
  sql: PostgresClient | PostgresTransaction,
  user: UserRow,
  now: Date,
  token = createSessionToken(),
): Promise<PostgresIssuedAuthSession> {
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  await sql`
    insert into public.auth_sessions (
      id, token_hash, user_id, expires_at, created_at
    ) values (
      ${randomUUID()},
      ${hashSessionToken(token)},
      ${user.id},
      ${expiresAt.toISOString()}::timestamptz,
      ${now.toISOString()}::timestamptz
    )
  `;
  return {
    token,
    expiresAt: expiresAt.toISOString(),
    user: mapAuthUser(user),
  };
}

async function getLoginThrottle(
  sql: PostgresClient,
  email: string,
): Promise<LoginThrottleRow | undefined> {
  const rows = await sql<LoginThrottleRow[]>`
    select failed_attempts, window_started_at, blocked_until
    from public.auth_login_throttles
    where key_hash = ${throttleKey(email)}
    limit 1
  `;
  return rows[0];
}

function remainingBlockSeconds(
  throttle: LoginThrottleRow | undefined,
  now: Date,
): number {
  if (!throttle?.blocked_until) return 0;
  return Math.max(
    0,
    Math.ceil(
      (Date.parse(asIso(throttle.blocked_until)) - now.getTime()) / 1_000,
    ),
  );
}

async function recordFailedLogin(
  sql: PostgresClient,
  email: string,
  now: Date,
): Promise<number> {
  return sql.begin(async (transaction) => {
    const key = throttleKey(email);
    // A row lock cannot serialize the first failed attempt because the row
    // does not exist yet. Lock the hashed identity as well so concurrent
    // failures cannot overwrite each other with the same attempt count.
    await transaction`
      select pg_advisory_xact_lock(hashtextextended(${key}, 0::bigint))
    `;
    const rows = await transaction<LoginThrottleRow[]>`
      select failed_attempts, window_started_at, blocked_until
      from public.auth_login_throttles
      where key_hash = ${key}
      for update
    `;
    const existing = rows[0];
    const withinWindow =
      existing !== undefined &&
      now.getTime() - Date.parse(asIso(existing.window_started_at)) <
        LOGIN_WINDOW_MS;
    const failedAttempts = withinWindow ? existing.failed_attempts + 1 : 1;
    const windowStartedAt = withinWindow
      ? asIso(existing.window_started_at)
      : now.toISOString();
    const blockedUntil =
      failedAttempts >= MAX_FAILED_LOGINS
        ? new Date(now.getTime() + LOGIN_BLOCK_MS).toISOString()
        : null;

    await transaction`
      insert into public.auth_login_throttles (
        key_hash, failed_attempts, window_started_at, blocked_until, updated_at
      ) values (
        ${key}, ${failedAttempts}, ${windowStartedAt}::timestamptz,
        ${blockedUntil}::timestamptz, ${now.toISOString()}::timestamptz
      )
      on conflict (key_hash) do update set
        failed_attempts = excluded.failed_attempts,
        window_started_at = excluded.window_started_at,
        blocked_until = excluded.blocked_until,
        updated_at = excluded.updated_at
    `;
    return blockedUntil ? LOGIN_BLOCK_MS / 1_000 : 0;
  });
}

export async function listUsersPostgres(
  sql: PostgresClient,
): Promise<AuthUser[]> {
  const rows = await sql<UserRow[]>`
    select id, email, display_name, role, password_hash, password_salt,
      must_change_password, is_active
    from public.users
    order by is_active desc, lower(display_name), email
  `;
  return rows.map(mapAuthUser);
}

export async function getUserByIdPostgres(
  sql: PostgresClient,
  userId: string,
): Promise<AuthUser | null> {
  const row = await credentialById(sql, userId);
  return row ? mapAuthUser(row) : null;
}

export async function getActiveUserByEmailPostgres(
  sql: PostgresClient,
  email: string,
): Promise<AuthUser | null> {
  const row = await credentialByEmail(sql, email);
  return row?.is_active ? mapAuthUser(row) : null;
}

export async function createLocalUserPostgres(
  sql: PostgresClient,
  input: CreateUserInput,
  now = new Date(),
): Promise<AuthUser> {
  const parsed = createUserInputSchema.parse(input);
  await assertPermanentAccountEmail(parsed.email);
  const digest = await hashPassword(parsed.password);
  const userId = randomUUID();
  try {
    await sql`
      insert into public.users (
        id, email, display_name, role, password_hash, password_salt,
        must_change_password, is_active, created_at, updated_at
      ) values (
        ${userId}, ${parsed.email}, ${parsed.displayName}, ${parsed.role},
        ${digest.hash}, ${digest.salt}, true, true,
        ${now.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz
      )
    `;
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new UserManagementError(
        "email_exists",
        "An account already uses this email address",
      );
    }
    throw error;
  }
  await sql`
    delete from public.auth_login_throttles
    where key_hash = ${throttleKey(parsed.email)}
  `;
  const created = await credentialById(sql, userId);
  if (!created) throw new Error("Created user could not be read back");
  return mapAuthUser(created);
}

export async function updateLocalUserPostgres(
  sql: PostgresClient,
  userId: string,
  input: UpdateUserInput,
  now = new Date(),
  actorUserId?: string,
): Promise<AuthUser> {
  const parsed = updateUserInputSchema.parse(input);
  try {
    return await sql.begin(async (transaction) => {
      // Serialize role-sensitive changes so two requests cannot remove the
      // final active director concurrently.
      await transaction`select pg_advisory_xact_lock(74192501)`;
      await transaction`select pg_advisory_xact_lock(74192502)`;
      const existingRows = await transaction<UserRow[]>`
        select id, email, display_name, role, password_hash, password_salt,
          must_change_password, is_active
        from public.users
        where id = ${userId}
        for update
      `;
      const existing = existingRows[0];
      if (!existing) {
        throw new UserManagementError("user_not_found", "User was not found");
      }

      const nextEmail = existing.email;
      const nextDisplayName = parsed.displayName ?? existing.display_name;
      const nextRole = parsed.role ?? existing.role;
      const nextIsActive = parsed.isActive ?? existing.is_active;
      if (
        existing.role === "director" &&
        existing.is_active &&
        (nextRole !== "director" || !nextIsActive)
      ) {
        const countRows = await transaction<Array<{ count: string }>>`
          select count(*)::text as count
          from public.users
          where role = 'director' and is_active = true
        `;
        if (Number(countRows[0]?.count ?? 0) <= 1) {
          throw new UserManagementError(
            "last_active_director",
            "The final active director cannot be deactivated or demoted",
          );
        }
      }

      if (
        existing.role === "manager" &&
        existing.is_active &&
        (nextRole !== "manager" || !nextIsActive)
      ) {
        const assignments = await transaction<
          Array<{ code: string; name: string }>
        >`
          select assignment.department_code as code, department.name
          from public.department_manager_assignments assignment
          join public.departments department
            on department.code = assignment.department_code
          where assignment.manager_user_id = ${userId}
          order by lower(department.name)
          for update of assignment
        `;
        if (assignments.length > 0) {
          if (!actorUserId || parsed.unassignDepartments !== true) {
            throw new UserManagementError(
              "manager_has_departments",
              `Reassign these departments before changing this Direct Supervisor account: ${assignments.map(({ name }) => name).join(", ")}`,
            );
          }

          for (const assignment of assignments) {
            await transaction`
              update public.department_manager_assignments
              set manager_user_id = null,
                updated_by_user_id = ${actorUserId},
                version = version + 1
              where department_code = ${assignment.code}
                and manager_user_id = ${userId}
            `;
            await transaction`
              insert into public.department_manager_assignment_events (
                department_code, previous_manager_user_id,
                new_manager_user_id, actor_user_id, created_at
              ) values (
                ${assignment.code}, ${userId}, null,
                ${actorUserId}, ${now.toISOString()}::timestamptz
              )
            `;
          }
        }
      }

      const rows = await transaction<UserRow[]>`
        update public.users
        set email = ${nextEmail}, display_name = ${nextDisplayName},
          role = ${nextRole}, is_active = ${nextIsActive},
          updated_at = ${now.toISOString()}::timestamptz
        where id = ${userId}
        returning id, email, display_name, role, password_hash, password_salt,
          must_change_password, is_active
      `;
      await transaction`
        delete from public.auth_login_throttles
        where key_hash in (${throttleKey(existing.email)}, ${throttleKey(nextEmail)})
      `;
      if (nextRole !== existing.role || nextIsActive !== existing.is_active) {
        await transaction`
          update public.auth_sessions
          set revoked_at = ${now.toISOString()}::timestamptz
          where user_id = ${userId} and revoked_at is null
        `;
      }
      const updated = rows[0];
      if (!updated) throw new Error("Updated user could not be read back");
      return mapAuthUser(updated);
    });
  } catch (error) {
    if (error instanceof UserManagementError) throw error;
    if (
      hasConstraint(error, "department_manager_assignments_manager_required")
    ) {
      throw new UserManagementError(
        "manager_has_departments",
        "Reassign this Direct Supervisor's departments before changing the account",
      );
    }
    if (isUniqueViolation(error)) {
      throw new UserManagementError(
        "email_exists",
        "An account already uses this email address",
      );
    }
    throw error;
  }
}

export async function resetLocalUserPasswordPostgres(
  sql: PostgresClient,
  userId: string,
  password: string,
  now = new Date(),
): Promise<AuthUser> {
  const digest = await hashPassword(password);
  return sql.begin(async (transaction) => {
    const existingRows = await transaction<UserRow[]>`
      select id, email, display_name, role, password_hash, password_salt,
        must_change_password, is_active
      from public.users where id = ${userId} for update
    `;
    const existing = existingRows[0];
    if (!existing) {
      throw new UserManagementError("user_not_found", "User was not found");
    }
    const rows = await transaction<UserRow[]>`
      update public.users
      set password_hash = ${digest.hash}, password_salt = ${digest.salt},
        must_change_password = true,
        password_changed_at = ${now.toISOString()}::timestamptz,
        updated_at = ${now.toISOString()}::timestamptz
      where id = ${userId}
      returning id, email, display_name, role, password_hash, password_salt,
        must_change_password, is_active
    `;
    await transaction`
      delete from public.auth_login_throttles
      where key_hash = ${throttleKey(existing.email)}
    `;
    await transaction`
      update public.auth_sessions
      set revoked_at = ${now.toISOString()}::timestamptz
      where user_id = ${userId} and revoked_at is null
    `;
    const updated = rows[0];
    if (!updated) throw new Error("Password-reset user could not be read back");
    return mapAuthUser(updated);
  });
}

export async function revokeUserSessionsPostgres(
  sql: PostgresClient,
  userId: string,
  now = new Date(),
): Promise<number> {
  const rows = await sql<Array<{ id: string }>>`
    update public.auth_sessions
    set revoked_at = ${now.toISOString()}::timestamptz
    where user_id = ${userId} and revoked_at is null
    returning id
  `;
  return rows.length;
}

export async function revokeSessionByTokenPostgres(
  sql: PostgresClient,
  token: string,
  now = new Date(),
): Promise<boolean> {
  const rows = await sql<Array<{ id: string }>>`
    update public.auth_sessions
    set revoked_at = ${now.toISOString()}::timestamptz
    where token_hash = ${hashSessionToken(token)} and revoked_at is null
    returning id
  `;
  return rows.length === 1;
}

export async function getSessionByTokenPostgres(
  sql: PostgresClient,
  token: string,
  now = new Date(),
): Promise<AuthSession | null> {
  if (!token) return null;
  const rows = await sql<SessionRow[]>`
    select u.id, u.email, u.display_name, u.role, u.password_hash,
      u.password_salt, u.must_change_password, u.is_active, s.expires_at
    from public.auth_sessions s
    join public.users u on u.id = s.user_id
    where s.token_hash = ${hashSessionToken(token)}
      and s.revoked_at is null
      and s.expires_at > ${now.toISOString()}::timestamptz
      and u.is_active = true
    limit 1
  `;
  return rows[0] ? mapAuthSession(rows[0]) : null;
}

export async function authenticateUserPostgres(
  sql: PostgresClient,
  email: string,
  password: string,
  now = new Date(),
): Promise<PostgresAuthenticationResult> {
  const normalizedEmail = normalizeEmail(email);
  const throttle = await getLoginThrottle(sql, normalizedEmail);
  const blockedSeconds = remainingBlockSeconds(throttle, now);
  if (blockedSeconds > 0) {
    return { kind: "throttled", retryAfterSeconds: blockedSeconds };
  }

  const credential = await credentialByEmail(sql, normalizedEmail);
  const usable = credential?.is_active ? credential : undefined;
  const valid = await verifyPassword(
    password,
    usable
      ? { hash: usable.password_hash, salt: usable.password_salt }
      : DUMMY_PASSWORD_DIGEST,
  );
  if (!usable || !valid) {
    const retryAfterSeconds = await recordFailedLogin(
      sql,
      normalizedEmail,
      now,
    );
    return retryAfterSeconds > 0
      ? { kind: "throttled", retryAfterSeconds }
      : { kind: "invalid" };
  }

  return sql.begin(async (transaction) => {
    const rows = await transaction<UserRow[]>`
      select id, email, display_name, role, password_hash, password_salt,
        must_change_password, is_active
      from public.users where id = ${usable.id} for update
    `;
    const current = rows[0];
    if (
      !current?.is_active ||
      current.email !== normalizedEmail ||
      current.password_hash !== usable.password_hash ||
      current.password_salt !== usable.password_salt
    ) {
      return { kind: "invalid" } as const;
    }
    await transaction`
      delete from public.auth_login_throttles
      where key_hash = ${throttleKey(normalizedEmail)}
    `;
    return {
      kind: "authenticated",
      session: await insertSession(transaction, current, now),
    } as const;
  });
}

export async function changeOwnPasswordPostgres(
  sql: PostgresClient,
  userId: string,
  currentPassword: string,
  newPassword: string,
  now = new Date(),
): Promise<PostgresChangePasswordResult> {
  const current = await credentialById(sql, userId);
  if (!current?.is_active) return { kind: "user_unavailable" };
  if (
    !(await verifyPassword(currentPassword, {
      hash: current.password_hash,
      salt: current.password_salt,
    }))
  ) {
    return { kind: "current_password_invalid" };
  }
  const digest = await hashPassword(newPassword);
  return sql.begin(async (transaction) => {
    const rows = await transaction<UserRow[]>`
      select id, email, display_name, role, password_hash, password_salt,
        must_change_password, is_active
      from public.users where id = ${userId} for update
    `;
    const latest = rows[0];
    if (!latest?.is_active) return { kind: "user_unavailable" } as const;
    if (
      latest.password_hash !== current.password_hash ||
      latest.password_salt !== current.password_salt
    ) {
      return { kind: "current_password_invalid" } as const;
    }
    const updatedRows = await transaction<UserRow[]>`
      update public.users
      set password_hash = ${digest.hash}, password_salt = ${digest.salt},
        must_change_password = false,
        password_changed_at = ${now.toISOString()}::timestamptz,
        updated_at = ${now.toISOString()}::timestamptz
      where id = ${userId}
      returning id, email, display_name, role, password_hash, password_salt,
        must_change_password, is_active
    `;
    await transaction`
      update public.auth_sessions
      set revoked_at = ${now.toISOString()}::timestamptz
      where user_id = ${userId} and revoked_at is null
    `;
    const updated = updatedRows[0];
    if (!updated)
      throw new Error("Password-changed user could not be read back");
    return {
      kind: "changed",
      session: await insertSession(transaction, updated, now),
    } as const;
  });
}
