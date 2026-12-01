import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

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
import { assertPermanentAccountEmail } from "@/lib/auth/account-email";
import {
  createUserInputSchema,
  updateUserInputSchema,
  type AuthSession,
  type AuthUser,
  type CreateUserInput,
  type UpdateUserInput,
  type UserRole,
} from "@/lib/domain/auth";
import {
  UserManagementError,
  type UserManagementErrorCode,
} from "@/lib/database/management-errors";
import type { PostgresClient } from "@/lib/database/postgres";
import {
  authenticateUserPostgres,
  changeOwnPasswordPostgres,
  createLocalUserPostgres,
  getActiveUserByEmailPostgres,
  getSessionByTokenPostgres,
  getUserByIdPostgres,
  listUsersPostgres,
  resetLocalUserPasswordPostgres,
  revokeSessionByTokenPostgres,
  revokeUserSessionsPostgres,
  updateLocalUserPostgres,
} from "@/lib/database/postgres-auth-repository";
import { isPostgresDatabase } from "@/lib/database/runtime-database";

export { UserManagementError } from "@/lib/database/management-errors";

const LOGIN_WINDOW_MS = 15 * 60 * 1_000;
const LOGIN_BLOCK_MS = 15 * 60 * 1_000;
const MAX_FAILED_LOGINS = 5;
const DUMMY_PASSWORD_DIGEST: PasswordDigest = {
  hash: Buffer.alloc(64).toString("base64url"),
  salt: Buffer.from("leave-calendar-dummy-login-salt", "utf8")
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
  must_change_password: number;
  is_active: number;
}

interface SessionRow extends UserRow {
  expires_at: string;
}

interface LoginThrottleRow {
  failed_attempts: number;
  window_started_at: string;
  blocked_until: string | null;
}

export interface IssuedAuthSession extends AuthSession {
  token: string;
}

export type AuthenticationResult =
  | { kind: "authenticated"; session: IssuedAuthSession }
  | { kind: "invalid" }
  | { kind: "throttled"; retryAfterSeconds: number };

export type ChangePasswordResult =
  | { kind: "changed"; session: IssuedAuthSession }
  | { kind: "current_password_invalid" }
  | { kind: "user_unavailable" };

export type { UserManagementErrorCode };

function nowIso(now: Date): string {
  return now.toISOString();
}

function addMilliseconds(now: Date, milliseconds: number): string {
  return new Date(now.getTime() + milliseconds).toISOString();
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
    isActive: row.is_active === 1,
    mustChangePassword: row.must_change_password === 1,
  };
}

function mapAuthSession(row: SessionRow): AuthSession {
  return {
    user: mapAuthUser(row),
    expiresAt: row.expires_at,
  };
}

function withImmediateTransaction<T>(
  database: DatabaseSync,
  operation: () => T,
): T {
  database.exec("begin immediate");
  try {
    const result = operation();
    database.exec("commit");
    return result;
  } catch (error) {
    database.exec("rollback");
    throw error;
  }
}

function isConstraintError(error: unknown, marker: string): boolean {
  return error instanceof Error && error.message.includes(marker);
}

function getCredentialByEmail(
  database: DatabaseSync,
  email: string,
): UserRow | undefined {
  return database
    .prepare(
      `
        select
          id, email, display_name, role, password_hash, password_salt,
          must_change_password, is_active
        from users
        where email = ? collate nocase
      `,
    )
    .get(normalizeEmail(email)) as UserRow | undefined;
}

function getCredentialById(
  database: DatabaseSync,
  userId: string,
): UserRow | undefined {
  return database
    .prepare(
      `
        select
          id, email, display_name, role, password_hash, password_salt,
          must_change_password, is_active
        from users
        where id = ?
      `,
    )
    .get(userId) as UserRow | undefined;
}

function insertSession(
  database: DatabaseSync,
  user: UserRow,
  now: Date,
  token = createSessionToken(),
): IssuedAuthSession {
  const expiresAt = addMilliseconds(now, SESSION_TTL_MS);
  database
    .prepare(
      `
        insert into auth_sessions (
          id, token_hash, user_id, expires_at, created_at
        ) values (?, ?, ?, ?, ?)
      `,
    )
    .run(
      randomUUID(),
      hashSessionToken(token),
      user.id,
      expiresAt,
      nowIso(now),
    );

  return {
    token,
    expiresAt,
    user: mapAuthUser(user),
  };
}

function throttleKey(email: string): string {
  return createHash("sha256")
    .update(`login:${normalizeEmail(email)}`, "utf8")
    .digest("hex");
}

function getLoginThrottle(
  database: DatabaseSync,
  email: string,
): LoginThrottleRow | undefined {
  return database
    .prepare(
      `
        select failed_attempts, window_started_at, blocked_until
        from auth_login_throttles
        where key_hash = ?
      `,
    )
    .get(throttleKey(email)) as LoginThrottleRow | undefined;
}

function getRemainingBlockSeconds(
  throttle: LoginThrottleRow | undefined,
  now: Date,
): number {
  if (!throttle?.blocked_until) {
    return 0;
  }

  return Math.max(
    0,
    Math.ceil((Date.parse(throttle.blocked_until) - now.getTime()) / 1_000),
  );
}

function recordFailedLogin(
  database: DatabaseSync,
  email: string,
  now: Date,
): number {
  return withImmediateTransaction(database, () => {
    const existing = getLoginThrottle(database, email);
    const withinWindow =
      existing !== undefined &&
      now.getTime() - Date.parse(existing.window_started_at) < LOGIN_WINDOW_MS;
    const failedAttempts = withinWindow ? existing.failed_attempts + 1 : 1;
    const windowStartedAt = withinWindow
      ? existing.window_started_at
      : nowIso(now);
    const blockedUntil =
      failedAttempts >= MAX_FAILED_LOGINS
        ? addMilliseconds(now, LOGIN_BLOCK_MS)
        : null;

    database
      .prepare(
        `
          insert into auth_login_throttles (
            key_hash, failed_attempts, window_started_at, blocked_until, updated_at
          ) values (?, ?, ?, ?, ?)
          on conflict (key_hash) do update set
            failed_attempts = excluded.failed_attempts,
            window_started_at = excluded.window_started_at,
            blocked_until = excluded.blocked_until,
            updated_at = excluded.updated_at
        `,
      )
      .run(
        throttleKey(email),
        failedAttempts,
        windowStartedAt,
        blockedUntil,
        nowIso(now),
      );

    return blockedUntil ? LOGIN_BLOCK_MS / 1_000 : 0;
  });
}

export function listUsers(database: DatabaseSync): AuthUser[];
export function listUsers(database: PostgresClient): Promise<AuthUser[]>;
export function listUsers(
  database: DatabaseSync | PostgresClient,
): AuthUser[] | Promise<AuthUser[]> {
  if (isPostgresDatabase(database)) return listUsersPostgres(database);
  const rows = database
    .prepare(
      `
        select
          id, email, display_name, role, password_hash, password_salt,
          must_change_password, is_active
        from users
        order by is_active desc, display_name collate nocase, email
      `,
    )
    .all() as unknown as UserRow[];

  return rows.map(mapAuthUser);
}

export function getUserById(
  database: DatabaseSync,
  userId: string,
): AuthUser | null;
export function getUserById(
  database: PostgresClient,
  userId: string,
): Promise<AuthUser | null>;
export function getUserById(
  database: DatabaseSync | PostgresClient,
  userId: string,
): AuthUser | null | Promise<AuthUser | null> {
  if (isPostgresDatabase(database)) {
    return getUserByIdPostgres(database, userId);
  }
  const row = getCredentialById(database, userId);
  return row ? mapAuthUser(row) : null;
}

export function getActiveUserByEmail(
  database: DatabaseSync,
  email: string,
): AuthUser | null;
export function getActiveUserByEmail(
  database: PostgresClient,
  email: string,
): Promise<AuthUser | null>;
export function getActiveUserByEmail(
  database: DatabaseSync | PostgresClient,
  email: string,
): AuthUser | null | Promise<AuthUser | null> {
  if (isPostgresDatabase(database)) {
    return getActiveUserByEmailPostgres(database, email);
  }
  const row = getCredentialByEmail(database, email);
  return row?.is_active === 1 ? mapAuthUser(row) : null;
}

export async function createLocalUser(
  database: DatabaseSync | PostgresClient,
  input: CreateUserInput,
  now = new Date(),
): Promise<AuthUser> {
  const parsed = createUserInputSchema.parse(input);
  if (isPostgresDatabase(database)) {
    return createLocalUserPostgres(database, parsed, now);
  }
  await assertPermanentAccountEmail(parsed.email);
  const digest = await hashPassword(parsed.password);
  const userId = randomUUID();

  try {
    database
      .prepare(
        `
          insert into users (
            id, email, display_name, role, password_hash, password_salt,
            must_change_password, is_active, created_at, updated_at
          ) values (?, ?, ?, ?, ?, ?, 1, 1, ?, ?)
        `,
      )
      .run(
        userId,
        parsed.email,
        parsed.displayName,
        parsed.role,
        digest.hash,
        digest.salt,
        nowIso(now),
        nowIso(now),
      );
  } catch (error) {
    if (isConstraintError(error, "users.email")) {
      throw new UserManagementError(
        "email_exists",
        "An account already uses this email address",
      );
    }
    throw error;
  }

  database
    .prepare("delete from auth_login_throttles where key_hash = ?")
    .run(throttleKey(parsed.email));

  const created = getCredentialById(database, userId);
  if (!created) {
    throw new Error("Created user could not be read back");
  }
  return mapAuthUser(created);
}

export function updateLocalUser(
  database: DatabaseSync,
  userId: string,
  input: UpdateUserInput,
  now?: Date,
  actorUserId?: string,
): AuthUser;
export function updateLocalUser(
  database: PostgresClient,
  userId: string,
  input: UpdateUserInput,
  now?: Date,
  actorUserId?: string,
): Promise<AuthUser>;
export function updateLocalUser(
  database: DatabaseSync | PostgresClient,
  userId: string,
  input: UpdateUserInput,
  now = new Date(),
  actorUserId?: string,
): AuthUser | Promise<AuthUser> {
  if (isPostgresDatabase(database)) {
    return updateLocalUserPostgres(database, userId, input, now, actorUserId);
  }
  const parsed = updateUserInputSchema.parse(input);

  try {
    return withImmediateTransaction(database, () => {
      const existing = getCredentialById(database, userId);
      if (!existing) {
        throw new UserManagementError("user_not_found", "User was not found");
      }

      const nextEmail = existing.email;
      const nextDisplayName = parsed.displayName ?? existing.display_name;
      const nextRole = parsed.role ?? existing.role;
      const nextIsActive =
        parsed.isActive === undefined
          ? existing.is_active
          : parsed.isActive
            ? 1
            : 0;

      if (
        existing.role === "manager" &&
        existing.is_active === 1 &&
        (nextRole !== "manager" || nextIsActive !== 1)
      ) {
        const departments = database
          .prepare(
            `
              select assignment.department_code as code, department.name
              from department_manager_assignments assignment
              join departments department
                on department.code = assignment.department_code
              where assignment.manager_user_id = ?
              order by department.name collate nocase
            `,
          )
          .all(userId) as unknown as Array<{ code: string; name: string }>;
        if (departments.length > 0) {
          if (!actorUserId || parsed.unassignDepartments !== true) {
            throw new UserManagementError(
              "manager_has_departments",
              `Reassign these departments before changing this Direct Supervisor account: ${departments.map(({ name }) => name).join(", ")}`,
            );
          }

          const changedAt = nowIso(now);
          for (const department of departments) {
            database
              .prepare(
                `
                  update department_manager_assignments
                  set manager_user_id = null, updated_by_user_id = ?,
                    version = version + 1, updated_at = ?
                  where department_code = ? and manager_user_id = ?
                `,
              )
              .run(actorUserId, changedAt, department.code, userId);
            database
              .prepare(
                `
                  insert into department_manager_assignment_events (
                    id, department_code, previous_manager_user_id,
                    new_manager_user_id, actor_user_id, created_at
                  ) values (?, ?, ?, null, ?, ?)
                `,
              )
              .run(
                randomUUID(),
                department.code,
                userId,
                actorUserId,
                changedAt,
              );
          }
        }
      }

      database
        .prepare(
          `
            update users
            set email = ?, display_name = ?, role = ?, is_active = ?, updated_at = ?
            where id = ?
          `,
        )
        .run(
          nextEmail,
          nextDisplayName,
          nextRole,
          nextIsActive,
          nowIso(now),
          userId,
        );

      database
        .prepare("delete from auth_login_throttles where key_hash = ?")
        .run(throttleKey(nextEmail));

      const identityChanged =
        nextRole !== existing.role || nextIsActive !== existing.is_active;
      if (identityChanged) {
        database
          .prepare(
            `
              update auth_sessions
              set revoked_at = ?
              where user_id = ? and revoked_at is null
            `,
          )
          .run(nowIso(now), userId);
      }

      const updated = getCredentialById(database, userId);
      if (!updated) {
        throw new Error("Updated user could not be read back");
      }
      return mapAuthUser(updated);
    });
  } catch (error) {
    if (isConstraintError(error, "last_active_director")) {
      throw new UserManagementError(
        "last_active_director",
        "The final active director cannot be deactivated or demoted",
      );
    }
    if (isConstraintError(error, "manager_has_departments")) {
      throw new UserManagementError(
        "manager_has_departments",
        "Reassign this Direct Supervisor's departments before changing the account",
      );
    }
    if (isConstraintError(error, "users.email")) {
      throw new UserManagementError(
        "email_exists",
        "An account already uses this email address",
      );
    }
    throw error;
  }
}

export async function resetLocalUserPassword(
  database: DatabaseSync | PostgresClient,
  userId: string,
  password: string,
  now = new Date(),
): Promise<AuthUser> {
  if (isPostgresDatabase(database)) {
    return resetLocalUserPasswordPostgres(database, userId, password, now);
  }
  const digest = await hashPassword(password);

  return withImmediateTransaction(database, () => {
    const existing = getCredentialById(database, userId);
    if (!existing) {
      throw new UserManagementError("user_not_found", "User was not found");
    }

    database
      .prepare(
        `
          update users
          set
            password_hash = ?,
            password_salt = ?,
            must_change_password = 1,
            password_changed_at = ?,
            updated_at = ?
          where id = ?
        `,
      )
      .run(digest.hash, digest.salt, nowIso(now), nowIso(now), userId);
    database
      .prepare("delete from auth_login_throttles where key_hash = ?")
      .run(throttleKey(existing.email));
    revokeUserSessions(database, userId, now);

    const updated = getCredentialById(database, userId);
    if (!updated) {
      throw new Error("Password-reset user could not be read back");
    }
    return mapAuthUser(updated);
  });
}

export function revokeUserSessions(
  database: DatabaseSync,
  userId: string,
  now?: Date,
): number;
export function revokeUserSessions(
  database: PostgresClient,
  userId: string,
  now?: Date,
): Promise<number>;
export function revokeUserSessions(
  database: DatabaseSync | PostgresClient,
  userId: string,
  now = new Date(),
): number | Promise<number> {
  if (isPostgresDatabase(database)) {
    return revokeUserSessionsPostgres(database, userId, now);
  }
  const result = database
    .prepare(
      `
        update auth_sessions
        set revoked_at = ?
        where user_id = ? and revoked_at is null
      `,
    )
    .run(nowIso(now), userId);
  return Number(result.changes);
}

export function revokeSessionByToken(
  database: DatabaseSync,
  token: string,
  now?: Date,
): boolean;
export function revokeSessionByToken(
  database: PostgresClient,
  token: string,
  now?: Date,
): Promise<boolean>;
export function revokeSessionByToken(
  database: DatabaseSync | PostgresClient,
  token: string,
  now = new Date(),
): boolean | Promise<boolean> {
  if (isPostgresDatabase(database)) {
    return revokeSessionByTokenPostgres(database, token, now);
  }
  const result = database
    .prepare(
      `
        update auth_sessions
        set revoked_at = ?
        where token_hash = ? and revoked_at is null
      `,
    )
    .run(nowIso(now), hashSessionToken(token));
  return Number(result.changes) === 1;
}

export function getSessionByToken(
  database: DatabaseSync,
  token: string,
  now?: Date,
): AuthSession | null;
export function getSessionByToken(
  database: PostgresClient,
  token: string,
  now?: Date,
): Promise<AuthSession | null>;
export function getSessionByToken(
  database: DatabaseSync | PostgresClient,
  token: string,
  now = new Date(),
): AuthSession | null | Promise<AuthSession | null> {
  if (isPostgresDatabase(database)) {
    return getSessionByTokenPostgres(database, token, now);
  }
  if (!token) {
    return null;
  }

  const row = database
    .prepare(
      `
        select
          u.id, u.email, u.display_name, u.role, u.password_hash,
          u.password_salt, u.must_change_password, u.is_active,
          s.expires_at
        from auth_sessions s
        join users u on u.id = s.user_id
        where s.token_hash = ?
          and s.revoked_at is null
          and s.expires_at > ?
          and u.is_active = 1
      `,
    )
    .get(hashSessionToken(token), nowIso(now)) as SessionRow | undefined;

  return row ? mapAuthSession(row) : null;
}

export async function authenticateUser(
  database: DatabaseSync | PostgresClient,
  email: string,
  password: string,
  now = new Date(),
): Promise<AuthenticationResult> {
  if (isPostgresDatabase(database)) {
    return authenticateUserPostgres(database, email, password, now);
  }
  const normalizedEmail = normalizeEmail(email);
  const existingThrottle = getLoginThrottle(database, normalizedEmail);
  const remainingBlockSeconds = getRemainingBlockSeconds(existingThrottle, now);

  if (remainingBlockSeconds > 0) {
    return { kind: "throttled", retryAfterSeconds: remainingBlockSeconds };
  }

  const credential = getCredentialByEmail(database, normalizedEmail);
  const usableCredential = credential?.is_active === 1 ? credential : undefined;
  const valid = await verifyPassword(
    password,
    usableCredential
      ? {
          hash: usableCredential.password_hash,
          salt: usableCredential.password_salt,
        }
      : DUMMY_PASSWORD_DIGEST,
  );

  if (!usableCredential || !valid) {
    const retryAfterSeconds = recordFailedLogin(database, normalizedEmail, now);
    return retryAfterSeconds > 0
      ? { kind: "throttled", retryAfterSeconds }
      : { kind: "invalid" };
  }

  return withImmediateTransaction(database, () => {
    const current = getCredentialById(database, usableCredential.id);
    if (
      !current ||
      current.is_active !== 1 ||
      current.email !== normalizedEmail ||
      current.password_hash !== usableCredential.password_hash ||
      current.password_salt !== usableCredential.password_salt
    ) {
      return { kind: "invalid" } as const;
    }

    database
      .prepare("delete from auth_login_throttles where key_hash = ?")
      .run(throttleKey(normalizedEmail));
    return {
      kind: "authenticated",
      session: insertSession(database, current, now),
    } as const;
  });
}

export async function changeOwnPassword(
  database: DatabaseSync | PostgresClient,
  userId: string,
  currentPassword: string,
  newPassword: string,
  now = new Date(),
): Promise<ChangePasswordResult> {
  if (isPostgresDatabase(database)) {
    return changeOwnPasswordPostgres(
      database,
      userId,
      currentPassword,
      newPassword,
      now,
    );
  }
  const current = getCredentialById(database, userId);
  if (!current || current.is_active !== 1) {
    return { kind: "user_unavailable" };
  }

  const passwordMatches = await verifyPassword(currentPassword, {
    hash: current.password_hash,
    salt: current.password_salt,
  });
  if (!passwordMatches) {
    return { kind: "current_password_invalid" };
  }

  const digest = await hashPassword(newPassword);
  return withImmediateTransaction(database, () => {
    const latest = getCredentialById(database, userId);
    if (!latest || latest.is_active !== 1) {
      return { kind: "user_unavailable" } as const;
    }
    if (
      latest.password_hash !== current.password_hash ||
      latest.password_salt !== current.password_salt
    ) {
      return { kind: "current_password_invalid" } as const;
    }

    database
      .prepare(
        `
          update users
          set
            password_hash = ?,
            password_salt = ?,
            must_change_password = 0,
            password_changed_at = ?,
            updated_at = ?
          where id = ?
        `,
      )
      .run(digest.hash, digest.salt, nowIso(now), nowIso(now), userId);
    revokeUserSessions(database, userId, now);

    const updated = getCredentialById(database, userId);
    if (!updated) {
      throw new Error("Password-changed user could not be read back");
    }
    return {
      kind: "changed",
      session: insertSession(database, updated, now),
    } as const;
  });
}
