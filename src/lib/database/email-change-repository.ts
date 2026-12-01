import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  assertPermanentAccountEmail,
  isDisposableAccountEmail,
  preloadAccountEmailPolicy,
} from "@/lib/auth/account-email";
import { verifyPassword } from "@/lib/auth/password";
import {
  deriveEmailChangeToken,
  EMAIL_CHANGE_TOKEN_TTL_MS,
  hashEmailChangeToken,
} from "@/lib/auth/email-change-token";
import type {
  PostgresClient,
  PostgresTransaction,
} from "@/lib/database/postgres";
import { isPostgresDatabase } from "@/lib/database/runtime-database";

const EMAIL_CHANGE_RATE_WINDOW_MS = 60 * 60 * 1_000;
const EMAIL_CHANGE_MAX_ATTEMPTS = 5;
const EMAIL_CONFIRM_RATE_WINDOW_MS = 15 * 60 * 1_000;
const EMAIL_CONFIRM_MAX_ATTEMPTS = 10;

export class AccountEmailChangeDisabledError extends Error {
  constructor() {
    super("Changing the sign-in email is disabled");
    this.name = "AccountEmailChangeDisabledError";
  }
}

const ACCOUNT_EMAIL_CHANGES_ENABLED = false;

function assertAccountEmailChangeEnabled(): void {
  if (!ACCOUNT_EMAIL_CHANGES_ENABLED) {
    throw new AccountEmailChangeDisabledError();
  }
}

interface CredentialRow {
  email: string;
  id: string;
  is_active: boolean | number;
  password_hash: string;
  password_salt: string;
}

interface RateLimitRow {
  attempt_count: number;
  blocked_until: Date | string | null;
  window_started_at: Date | string;
}

interface EmailChangeRow {
  cancelled_at: Date | string | null;
  confirmed_at: Date | string | null;
  expires_at: Date | string;
  id: string;
  new_email: string;
  old_email: string;
  user_id: string;
}

export type RequestEmailChangeResult =
  | {
      expiresAt: string;
      kind: "requested";
      pendingEmail: string;
      requestId: string;
    }
  | { kind: "current_password_invalid" }
  | { kind: "email_exists" }
  | { kind: "same_email" }
  | { kind: "user_unavailable" }
  | { kind: "rate_limited"; retryAfterSeconds: number };

export type ConfirmEmailChangeResult =
  | { kind: "changed"; newEmail: string; oldEmail: string }
  | { kind: "disposable_email" }
  | { kind: "email_exists" }
  | { kind: "invalid_or_expired" }
  | { kind: "user_unavailable" }
  | { kind: "rate_limited"; retryAfterSeconds: number };

export type ConfirmationAttemptResult =
  | { kind: "allowed" }
  | { kind: "user_unavailable" }
  | { kind: "rate_limited"; retryAfterSeconds: number };

function iso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function active(value: boolean | number): boolean {
  return value === true || value === 1;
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

function retryAfterSeconds(row: RateLimitRow, now: Date): number {
  const end = row.blocked_until
    ? Date.parse(iso(row.blocked_until))
    : Date.parse(iso(row.window_started_at)) + EMAIL_CHANGE_RATE_WINDOW_MS;
  return Math.max(1, Math.ceil((end - now.getTime()) / 1_000));
}

function confirmationRetryAfterSeconds(row: RateLimitRow, now: Date): number {
  const end = row.blocked_until
    ? Date.parse(iso(row.blocked_until))
    : Date.parse(iso(row.window_started_at)) + EMAIL_CONFIRM_RATE_WINDOW_MS;
  return Math.max(1, Math.ceil((end - now.getTime()) / 1_000));
}

function consumeRateLimitSqlite(
  database: DatabaseSync,
  userId: string,
  now: Date,
): number {
  return withImmediateTransaction(database, () => {
    const row = database
      .prepare(
        `select attempt_count, window_started_at, blocked_until
         from auth_email_change_rate_limits where user_id = ?`,
      )
      .get(userId) as RateLimitRow | undefined;
    const nowValue = now.toISOString();
    const windowElapsed =
      !row ||
      now.getTime() - Date.parse(iso(row.window_started_at)) >=
        EMAIL_CHANGE_RATE_WINDOW_MS;
    if (windowElapsed) {
      database
        .prepare(
          `insert into auth_email_change_rate_limits (
             user_id, attempt_count, window_started_at, blocked_until, updated_at
           ) values (?, 1, ?, null, ?)
           on conflict (user_id) do update set
             attempt_count = 1, window_started_at = excluded.window_started_at,
             blocked_until = null, updated_at = excluded.updated_at`,
        )
        .run(userId, nowValue, nowValue);
      return 0;
    }
    if (
      (row.blocked_until &&
        Date.parse(iso(row.blocked_until)) > now.getTime()) ||
      row.attempt_count >= EMAIL_CHANGE_MAX_ATTEMPTS
    ) {
      const blockedUntil = new Date(
        Date.parse(iso(row.window_started_at)) + EMAIL_CHANGE_RATE_WINDOW_MS,
      ).toISOString();
      database
        .prepare(
          `update auth_email_change_rate_limits
           set blocked_until = ?, updated_at = ? where user_id = ?`,
        )
        .run(blockedUntil, nowValue, userId);
      return retryAfterSeconds({ ...row, blocked_until: blockedUntil }, now);
    }
    database
      .prepare(
        `update auth_email_change_rate_limits
         set attempt_count = attempt_count + 1, updated_at = ? where user_id = ?`,
      )
      .run(nowValue, userId);
    return 0;
  });
}

async function consumeRateLimitPostgres(
  sql: PostgresClient,
  userId: string,
  now: Date,
): Promise<number> {
  return sql.begin(async (transaction) => {
    await transaction`
      select pg_advisory_xact_lock(hashtextextended(
        ${`email-change:${userId}`}, 0::bigint
      ))
    `;
    const rows = await transaction<RateLimitRow[]>`
      select attempt_count, window_started_at, blocked_until
      from public.auth_email_change_rate_limits
      where user_id = ${userId}
      for update
    `;
    const row = rows[0];
    const windowElapsed =
      !row ||
      now.getTime() - Date.parse(iso(row.window_started_at)) >=
        EMAIL_CHANGE_RATE_WINDOW_MS;
    if (windowElapsed) {
      await transaction`
        insert into public.auth_email_change_rate_limits (
          user_id, attempt_count, window_started_at, blocked_until, updated_at
        ) values (
          ${userId}, 1, ${now.toISOString()}::timestamptz, null,
          ${now.toISOString()}::timestamptz
        )
        on conflict (user_id) do update set
          attempt_count = 1,
          window_started_at = excluded.window_started_at,
          blocked_until = null,
          updated_at = excluded.updated_at
      `;
      return 0;
    }
    if (
      (row.blocked_until &&
        Date.parse(iso(row.blocked_until)) > now.getTime()) ||
      row.attempt_count >= EMAIL_CHANGE_MAX_ATTEMPTS
    ) {
      const blockedUntil = new Date(
        Date.parse(iso(row.window_started_at)) + EMAIL_CHANGE_RATE_WINDOW_MS,
      ).toISOString();
      await transaction`
        update public.auth_email_change_rate_limits
        set blocked_until = ${blockedUntil}::timestamptz,
          updated_at = ${now.toISOString()}::timestamptz
        where user_id = ${userId}
      `;
      return retryAfterSeconds({ ...row, blocked_until: blockedUntil }, now);
    }
    await transaction`
      update public.auth_email_change_rate_limits
      set attempt_count = attempt_count + 1,
        updated_at = ${now.toISOString()}::timestamptz
      where user_id = ${userId}
    `;
    return 0;
  });
}

function consumeConfirmationRateLimitSqlite(
  database: DatabaseSync,
  userId: string,
  now: Date,
): ConfirmationAttemptResult {
  return withImmediateTransaction(database, () => {
    const credential = sqliteCredential(database, userId);
    if (!credential || !active(credential.is_active)) {
      return { kind: "user_unavailable" } as const;
    }
    const row = database
      .prepare(
        `select attempt_count, window_started_at, blocked_until
         from auth_email_change_confirmation_rate_limits where user_id = ?`,
      )
      .get(userId) as RateLimitRow | undefined;
    const nowValue = now.toISOString();
    const windowElapsed =
      !row ||
      now.getTime() - Date.parse(iso(row.window_started_at)) >=
        EMAIL_CONFIRM_RATE_WINDOW_MS;
    if (windowElapsed) {
      database
        .prepare(
          `insert into auth_email_change_confirmation_rate_limits (
             user_id, attempt_count, window_started_at, blocked_until, updated_at
           ) values (?, 1, ?, null, ?)
           on conflict (user_id) do update set
             attempt_count = 1, window_started_at = excluded.window_started_at,
             blocked_until = null, updated_at = excluded.updated_at`,
        )
        .run(userId, nowValue, nowValue);
      return { kind: "allowed" } as const;
    }
    if (
      (row.blocked_until &&
        Date.parse(iso(row.blocked_until)) > now.getTime()) ||
      row.attempt_count >= EMAIL_CONFIRM_MAX_ATTEMPTS
    ) {
      const blockedUntil = new Date(
        Date.parse(iso(row.window_started_at)) + EMAIL_CONFIRM_RATE_WINDOW_MS,
      ).toISOString();
      database
        .prepare(
          `update auth_email_change_confirmation_rate_limits
           set blocked_until = ?, updated_at = ? where user_id = ?`,
        )
        .run(blockedUntil, nowValue, userId);
      return {
        kind: "rate_limited",
        retryAfterSeconds: confirmationRetryAfterSeconds(
          { ...row, blocked_until: blockedUntil },
          now,
        ),
      } as const;
    }
    database
      .prepare(
        `update auth_email_change_confirmation_rate_limits
         set attempt_count = attempt_count + 1, updated_at = ? where user_id = ?`,
      )
      .run(nowValue, userId);
    return { kind: "allowed" } as const;
  });
}

async function consumeConfirmationRateLimitPostgres(
  sql: PostgresClient,
  userId: string,
  now: Date,
): Promise<ConfirmationAttemptResult> {
  return sql.begin(async (transaction) => {
    await transaction`
      select pg_advisory_xact_lock(hashtextextended(
        ${`email-confirm:${userId}`}, 0::bigint
      ))
    `;
    const credential = await postgresCredential(transaction, userId, true);
    if (!credential || !active(credential.is_active)) {
      return { kind: "user_unavailable" } as const;
    }
    const rows = await transaction<RateLimitRow[]>`
      select attempt_count, window_started_at, blocked_until
      from public.auth_email_change_confirmation_rate_limits
      where user_id = ${userId}
      for update
    `;
    const row = rows[0];
    const windowElapsed =
      !row ||
      now.getTime() - Date.parse(iso(row.window_started_at)) >=
        EMAIL_CONFIRM_RATE_WINDOW_MS;
    if (windowElapsed) {
      await transaction`
        insert into public.auth_email_change_confirmation_rate_limits (
          user_id, attempt_count, window_started_at, blocked_until, updated_at
        ) values (
          ${userId}, 1, ${now.toISOString()}::timestamptz, null,
          ${now.toISOString()}::timestamptz
        )
        on conflict (user_id) do update set
          attempt_count = 1,
          window_started_at = excluded.window_started_at,
          blocked_until = null,
          updated_at = excluded.updated_at
      `;
      return { kind: "allowed" } as const;
    }
    if (
      (row.blocked_until &&
        Date.parse(iso(row.blocked_until)) > now.getTime()) ||
      row.attempt_count >= EMAIL_CONFIRM_MAX_ATTEMPTS
    ) {
      const blockedUntil = new Date(
        Date.parse(iso(row.window_started_at)) + EMAIL_CONFIRM_RATE_WINDOW_MS,
      ).toISOString();
      await transaction`
        update public.auth_email_change_confirmation_rate_limits
        set blocked_until = ${blockedUntil}::timestamptz,
          updated_at = ${now.toISOString()}::timestamptz
        where user_id = ${userId}
      `;
      return {
        kind: "rate_limited",
        retryAfterSeconds: confirmationRetryAfterSeconds(
          { ...row, blocked_until: blockedUntil },
          now,
        ),
      } as const;
    }
    await transaction`
      update public.auth_email_change_confirmation_rate_limits
      set attempt_count = attempt_count + 1,
        updated_at = ${now.toISOString()}::timestamptz
      where user_id = ${userId}
    `;
    return { kind: "allowed" } as const;
  });
}

export function consumeEmailChangeConfirmationAttempt(
  database: DatabaseSync,
  userId: string,
  now?: Date,
): ConfirmationAttemptResult;
export function consumeEmailChangeConfirmationAttempt(
  database: PostgresClient,
  userId: string,
  now?: Date,
): Promise<ConfirmationAttemptResult>;
export function consumeEmailChangeConfirmationAttempt(
  database: DatabaseSync | PostgresClient,
  userId: string,
  now = new Date(),
): ConfirmationAttemptResult | Promise<ConfirmationAttemptResult> {
  assertAccountEmailChangeEnabled();
  return isPostgresDatabase(database)
    ? consumeConfirmationRateLimitPostgres(database, userId, now)
    : consumeConfirmationRateLimitSqlite(database, userId, now);
}

function sqliteCredential(
  database: DatabaseSync,
  userId: string,
): CredentialRow | undefined {
  return database
    .prepare(
      `select id, email, password_hash, password_salt, is_active
       from users where id = ?`,
    )
    .get(userId) as CredentialRow | undefined;
}

async function postgresCredential(
  sql: PostgresClient | PostgresTransaction,
  userId: string,
  lock = false,
): Promise<CredentialRow | undefined> {
  const rows = lock
    ? await sql<CredentialRow[]>`
        select id, email, password_hash, password_salt, is_active
        from public.users where id = ${userId} for update
      `
    : await sql<CredentialRow[]>`
        select id, email, password_hash, password_salt, is_active
        from public.users where id = ${userId}
      `;
  return rows[0];
}

async function lockEmailChangeUserPostgres(
  transaction: PostgresTransaction,
  userId: string,
): Promise<CredentialRow | undefined> {
  // Email-change transactions always acquire locks in this order:
  // per-user advisory lock -> users row -> email-change request rows.
  // Password resets and role/account changes already lock users first before
  // migration triggers cancel pending requests, so preserving that order
  // prevents a user/request deadlock.
  await transaction`
    select pg_advisory_xact_lock(hashtextextended(
      ${`email-change:${userId}`}, 0::bigint
    ))
  `;
  return postgresCredential(transaction, userId, true);
}

function insertCancellationEventsSqlite(
  database: DatabaseSync,
  userId: string,
  now: Date,
  exceptRequestId?: string,
): void {
  const exclusion = exceptRequestId ? " and id <> ?" : "";
  const parameters = exceptRequestId
    ? [now.toISOString(), userId, exceptRequestId]
    : [now.toISOString(), userId];
  database
    .prepare(
      `insert into auth_email_change_events (
         id, request_id, user_id, event_type, old_email, new_email, created_at
       )
       select lower(hex(randomblob(16))), id, user_id, 'cancelled', old_email,
         new_email, ?
       from auth_email_change_requests
       where user_id = ? and confirmed_at is null and cancelled_at is null${exclusion}`,
    )
    .run(...parameters);
  database
    .prepare(
      `update auth_email_change_requests set cancelled_at = ?
       where user_id = ? and confirmed_at is null and cancelled_at is null${exclusion}`,
    )
    .run(...parameters);
}

async function insertCancellationEventsPostgres(
  transaction: PostgresTransaction,
  userId: string,
  now: Date,
  exceptRequestId?: string,
): Promise<void> {
  await transaction`
    insert into public.auth_email_change_events (
      request_id, user_id, event_type, old_email, new_email, created_at
    )
    select id, user_id, 'cancelled', old_email, new_email,
      ${now.toISOString()}::timestamptz
    from public.auth_email_change_requests
    where user_id = ${userId}
      and confirmed_at is null and cancelled_at is null
      and (${exceptRequestId ?? null}::uuid is null or id <> ${exceptRequestId ?? null}::uuid)
  `;
  await transaction`
    update public.auth_email_change_requests
    set cancelled_at = ${now.toISOString()}::timestamptz
    where user_id = ${userId}
      and confirmed_at is null and cancelled_at is null
      and (${exceptRequestId ?? null}::uuid is null or id <> ${exceptRequestId ?? null}::uuid)
  `;
}

export async function requestAccountEmailChange(
  database: DatabaseSync | PostgresClient,
  input: {
    currentPassword: string;
    newEmail: string;
    notificationSecret: string;
    userId: string;
  },
  now = new Date(),
): Promise<RequestEmailChangeResult> {
  assertAccountEmailChangeEnabled();
  await assertPermanentAccountEmail(input.newEmail);
  const limitedFor = isPostgresDatabase(database)
    ? await consumeRateLimitPostgres(database, input.userId, now)
    : consumeRateLimitSqlite(database, input.userId, now);
  if (limitedFor > 0) {
    return { kind: "rate_limited", retryAfterSeconds: limitedFor };
  }

  const credential = isPostgresDatabase(database)
    ? await postgresCredential(database, input.userId)
    : sqliteCredential(database, input.userId);
  if (!credential || !active(credential.is_active)) {
    return { kind: "user_unavailable" };
  }
  if (credential.email === input.newEmail) return { kind: "same_email" };
  if (
    !(await verifyPassword(input.currentPassword, {
      hash: credential.password_hash,
      salt: credential.password_salt,
    }))
  ) {
    return { kind: "current_password_invalid" };
  }

  const requestId = randomUUID();
  const token = deriveEmailChangeToken(
    { newEmail: input.newEmail, requestId, userId: input.userId },
    input.notificationSecret,
  );
  const tokenHash = hashEmailChangeToken(token);
  const expiresAt = new Date(now.getTime() + EMAIL_CHANGE_TOKEN_TTL_MS);

  if (isPostgresDatabase(database)) {
    return database.begin(async (transaction) => {
      const latest = await lockEmailChangeUserPostgres(
        transaction,
        input.userId,
      );
      if (!latest || !active(latest.is_active)) {
        return { kind: "user_unavailable" } as const;
      }
      if (
        latest.password_hash !== credential.password_hash ||
        latest.password_salt !== credential.password_salt
      ) {
        return { kind: "current_password_invalid" } as const;
      }
      if (latest.email === input.newEmail)
        return { kind: "same_email" } as const;
      const duplicate = await transaction<Array<{ id: string }>>`
        select id from public.users
        where email = ${input.newEmail} and id <> ${input.userId}
        limit 1
      `;
      if (duplicate[0]) return { kind: "email_exists" } as const;

      await insertCancellationEventsPostgres(transaction, input.userId, now);
      await transaction`
        insert into public.auth_email_change_requests (
          id, user_id, old_email, new_email, token_hash, expires_at,
          created_at, updated_at
        ) values (
          ${requestId}::uuid, ${input.userId}, ${latest.email}, ${input.newEmail},
          ${tokenHash}, ${expiresAt.toISOString()}::timestamptz,
          ${now.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz
        )
      `;
      await transaction`
        insert into public.auth_email_change_events (
          request_id, user_id, event_type, old_email, new_email, created_at
        ) values (
          ${requestId}::uuid, ${input.userId}, 'requested', ${latest.email},
          ${input.newEmail}, ${now.toISOString()}::timestamptz
        )
      `;
      return {
        expiresAt: expiresAt.toISOString(),
        kind: "requested",
        pendingEmail: input.newEmail,
        requestId,
      } as const;
    });
  }

  return withImmediateTransaction(database, () => {
    const latest = sqliteCredential(database, input.userId);
    if (!latest || !active(latest.is_active)) {
      return { kind: "user_unavailable" } as const;
    }
    if (
      latest.password_hash !== credential.password_hash ||
      latest.password_salt !== credential.password_salt
    ) {
      return { kind: "current_password_invalid" } as const;
    }
    if (latest.email === input.newEmail) return { kind: "same_email" } as const;
    const duplicate = database
      .prepare(
        "select id from users where email = ? collate nocase and id <> ?",
      )
      .get(input.newEmail, input.userId);
    if (duplicate) return { kind: "email_exists" } as const;

    insertCancellationEventsSqlite(database, input.userId, now);
    database
      .prepare(
        `insert into auth_email_change_requests (
          id, user_id, old_email, new_email, token_hash, expires_at,
          created_at, updated_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        requestId,
        input.userId,
        latest.email,
        input.newEmail,
        tokenHash,
        expiresAt.toISOString(),
        now.toISOString(),
        now.toISOString(),
      );
    database
      .prepare(
        `insert into auth_email_change_events (
          id, request_id, user_id, event_type, old_email, new_email, created_at
        ) values (?, ?, ?, 'requested', ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        requestId,
        input.userId,
        latest.email,
        input.newEmail,
        now.toISOString(),
      );
    return {
      expiresAt: expiresAt.toISOString(),
      kind: "requested",
      pendingEmail: input.newEmail,
      requestId,
    } as const;
  });
}

function isPostgresUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "23505"
  );
}

export async function confirmAccountEmailChange(
  database: DatabaseSync | PostgresClient,
  userId: string,
  token: string,
  now = new Date(),
): Promise<ConfirmEmailChangeResult> {
  assertAccountEmailChangeEnabled();
  // Preload before opening a transaction, then re-evaluate the exact locked
  // row inside it. This makes a policy update apply to already-pending links
  // without holding a database lock across asynchronous policy loading.
  await preloadAccountEmailPolicy();
  const confirmationAttempt = isPostgresDatabase(database)
    ? await consumeConfirmationRateLimitPostgres(database, userId, now)
    : consumeConfirmationRateLimitSqlite(database, userId, now);
  if (confirmationAttempt.kind !== "allowed") return confirmationAttempt;
  const tokenHash = hashEmailChangeToken(token);
  if (isPostgresDatabase(database)) {
    try {
      return await database.begin(async (transaction) => {
        const credential = await lockEmailChangeUserPostgres(
          transaction,
          userId,
        );
        if (!credential || !active(credential.is_active)) {
          return { kind: "user_unavailable" } as const;
        }
        const rows = await transaction<EmailChangeRow[]>`
          select id, user_id, old_email, new_email, expires_at,
            confirmed_at, cancelled_at
          from public.auth_email_change_requests
          where token_hash = ${tokenHash} and user_id = ${userId}
          for update
        `;
        const change = rows[0];
        if (!change || change.confirmed_at || change.cancelled_at) {
          return { kind: "invalid_or_expired" } as const;
        }
        if (Date.parse(iso(change.expires_at)) <= now.getTime()) {
          await transaction`
            insert into public.auth_email_change_events (
              request_id, user_id, event_type, old_email, new_email, created_at
            ) values (
              ${change.id}::uuid, ${userId}, 'expired', ${change.old_email},
              ${change.new_email}, ${now.toISOString()}::timestamptz
            )
          `;
          await transaction`
            update public.auth_email_change_requests
            set cancelled_at = ${now.toISOString()}::timestamptz
            where id = ${change.id}::uuid
          `;
          return { kind: "invalid_or_expired" } as const;
        }
        if (credential.email !== change.old_email) {
          return { kind: "user_unavailable" } as const;
        }
        if (isDisposableAccountEmail(change.new_email)) {
          await insertCancellationEventsPostgres(transaction, userId, now);
          return { kind: "disposable_email" } as const;
        }
        const duplicate = await transaction<Array<{ id: string }>>`
          select id from public.users
          where email = ${change.new_email} and id <> ${userId}
          limit 1
        `;
        if (duplicate[0]) return { kind: "email_exists" } as const;

        await transaction`
          update public.users set email = ${change.new_email},
            updated_at = ${now.toISOString()}::timestamptz
          where id = ${userId}
        `;
        await transaction`
          update public.auth_sessions set revoked_at = ${now.toISOString()}::timestamptz
          where user_id = ${userId} and revoked_at is null
        `;
        await insertCancellationEventsPostgres(
          transaction,
          userId,
          now,
          change.id,
        );
        await transaction`
          update public.auth_email_change_requests
          set confirmed_at = ${now.toISOString()}::timestamptz
          where id = ${change.id}::uuid
        `;
        await transaction`
          insert into public.auth_email_change_events (
            request_id, user_id, event_type, old_email, new_email, created_at
          ) values (
            ${change.id}::uuid, ${userId}, 'confirmed', ${change.old_email},
            ${change.new_email}, ${now.toISOString()}::timestamptz
          )
        `;
        await transaction`
          delete from public.auth_login_throttles
          where key_hash in (
            ${loginThrottleKey(change.old_email)},
            ${loginThrottleKey(change.new_email)}
          )
        `;
        await transaction`
          delete from public.auth_email_change_rate_limits where user_id = ${userId}
        `;
        await transaction`
          delete from public.auth_email_change_confirmation_rate_limits
          where user_id = ${userId}
        `;
        return {
          kind: "changed",
          newEmail: change.new_email,
          oldEmail: change.old_email,
        } as const;
      });
    } catch (error) {
      if (isPostgresUniqueViolation(error)) return { kind: "email_exists" };
      throw error;
    }
  }

  try {
    return withImmediateTransaction(database, () => {
      const change = database
        .prepare(
          `select id, user_id, old_email, new_email, expires_at,
            confirmed_at, cancelled_at
           from auth_email_change_requests
           where token_hash = ? and user_id = ?`,
        )
        .get(tokenHash, userId) as EmailChangeRow | undefined;
      if (!change || change.confirmed_at || change.cancelled_at) {
        return { kind: "invalid_or_expired" } as const;
      }
      if (Date.parse(iso(change.expires_at)) <= now.getTime()) {
        database
          .prepare(
            `insert into auth_email_change_events (
              id, request_id, user_id, event_type, old_email, new_email, created_at
            ) values (?, ?, ?, 'expired', ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            change.id,
            userId,
            change.old_email,
            change.new_email,
            now.toISOString(),
          );
        database
          .prepare(
            "update auth_email_change_requests set cancelled_at = ? where id = ?",
          )
          .run(now.toISOString(), change.id);
        return { kind: "invalid_or_expired" } as const;
      }
      const credential = sqliteCredential(database, userId);
      if (
        !credential ||
        !active(credential.is_active) ||
        credential.email !== change.old_email
      ) {
        return { kind: "user_unavailable" } as const;
      }
      if (isDisposableAccountEmail(change.new_email)) {
        insertCancellationEventsSqlite(database, userId, now);
        return { kind: "disposable_email" } as const;
      }
      const duplicate = database
        .prepare(
          "select id from users where email = ? collate nocase and id <> ?",
        )
        .get(change.new_email, userId);
      if (duplicate) return { kind: "email_exists" } as const;

      database
        .prepare("update users set email = ?, updated_at = ? where id = ?")
        .run(change.new_email, now.toISOString(), userId);
      database
        .prepare(
          `update auth_sessions set revoked_at = ?
           where user_id = ? and revoked_at is null`,
        )
        .run(now.toISOString(), userId);
      insertCancellationEventsSqlite(database, userId, now, change.id);
      database
        .prepare(
          "update auth_email_change_requests set confirmed_at = ? where id = ?",
        )
        .run(now.toISOString(), change.id);
      database
        .prepare(
          `insert into auth_email_change_events (
            id, request_id, user_id, event_type, old_email, new_email, created_at
          ) values (?, ?, ?, 'confirmed', ?, ?, ?)`,
        )
        .run(
          randomUUID(),
          change.id,
          userId,
          change.old_email,
          change.new_email,
          now.toISOString(),
        );
      database
        .prepare("delete from auth_login_throttles where key_hash in (?, ?)")
        .run(
          loginThrottleKey(change.old_email),
          loginThrottleKey(change.new_email),
        );
      database
        .prepare("delete from auth_email_change_rate_limits where user_id = ?")
        .run(userId);
      database
        .prepare(
          "delete from auth_email_change_confirmation_rate_limits where user_id = ?",
        )
        .run(userId);
      return {
        kind: "changed",
        newEmail: change.new_email,
        oldEmail: change.old_email,
      } as const;
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes("users.email")) {
      return { kind: "email_exists" };
    }
    throw error;
  }
}

function loginThrottleKey(email: string): string {
  return hashEmailChangeToken(`login:${email.trim().toLowerCase()}`);
}
