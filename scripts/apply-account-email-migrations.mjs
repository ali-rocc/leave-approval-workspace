import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import postgres from "postgres";

const databaseUrl = process.env.SUPABASE_DATABASE_URL?.trim();
if (!databaseUrl) {
  throw new Error(
    "SUPABASE_DATABASE_URL is required. Load the server-only .env.local file first.",
  );
}

const shouldApply = process.argv.includes("--apply");
const sql = postgres(databaseUrl, {
  connect_timeout: 10,
  idle_timeout: 5,
  max: 1,
  prepare: false,
});

async function schemaState() {
  const [state] = await sql.unsafe(`
    select
      to_regclass('public.users') is not null as users_table,
      to_regclass('public.notification_outbox') is not null as outbox_table,
      to_regclass('public.auth_email_change_requests') is not null
        as requests_table,
      to_regclass('public.auth_email_change_events') is not null
        as events_table,
      to_regclass('public.auth_email_change_rate_limits') is not null
        as rate_limits_table,
      exists (
        select 1
        from information_schema.columns
        where table_schema = 'public'
          and table_name = 'notification_outbox'
          and column_name = 'email_change_request_id'
      ) as outbox_email_change_column,
      exists (
        select 1
        from pg_trigger
        where tgname = 'users_cancel_pending_email_changes_after_security_change'
          and not tgisinternal
      ) as security_change_trigger,
      exists (
        select 1
        from pg_trigger
        where tgname = 'auth_email_change_requests_enqueue_verification'
          and not tgisinternal
      ) as verification_trigger,
      exists (
        select 1
        from pg_trigger
        where tgname = 'auth_email_change_requests_enqueue_changed_alert'
          and not tgisinternal
      ) as changed_alert_trigger,
      exists (
        select 1
        from pg_proc
        where proname = 'cancel_stale_account_notification_delivery'
          and pg_get_functiondef(oid) like
            '%attempts = least(attempts, max_attempts - 1)%'
      ) as retarget_function,
      exists (
        select 1
        from pg_trigger
        where tgname = 'users_enqueue_assignee_account_change_review'
          and not tgisinternal
          and pg_get_triggerdef(oid) not ilike '%email%'
          and pg_get_triggerdef(oid) ilike '%role%'
          and pg_get_triggerdef(oid) ilike '%is_active%'
      ) as narrowed_assignee_trigger,
      to_regclass(
        'public.auth_email_change_confirmation_rate_limits'
      ) is not null as confirmation_rate_limits_table
  `);
  return state;
}

function migration009Installed(state) {
  return (
    state.requests_table &&
    state.events_table &&
    state.rate_limits_table &&
    state.security_change_trigger
  );
}

function migration010Installed(state) {
  return (
    state.outbox_email_change_column &&
    state.verification_trigger &&
    state.changed_alert_trigger
  );
}

function migration011Installed(state) {
  return state.retarget_function && state.narrowed_assignee_trigger;
}

function migration012Installed(state) {
  return state.confirmation_rate_limits_table;
}

async function notificationSummary() {
  const byStatus = await sql.unsafe(`
    select status, event_type, count(*)::integer as count
    from public.notification_outbox
    group by status, event_type
    order by status, event_type
  `);
  const [deliveryState] = await sql.unsafe(`
    select
      count(*) filter (
        where status = 'processing' and lease_expires_at > now()
      )::integer as active_leases,
      count(*) filter (
        where status = 'processing' and lease_expires_at <= now()
      )::integer as expired_leases,
      count(*) filter (
        where status = 'processing'
          and public.notification_is_current(notification_outbox)
      )::integer as current_processing,
      count(*) filter (
        where status = 'queued'
          and public.notification_is_current(notification_outbox)
      )::integer as current_queued
    from public.notification_outbox
  `);
  return { byStatus, deliveryState };
}

function assertConsistent(state) {
  if (!state.users_table || !state.outbox_table) {
    throw new Error(
      "The baseline Supabase schema is missing. Apply migrations through 202607260008 first.",
    );
  }

  const migration009Parts = [
    state.requests_table,
    state.events_table,
    state.rate_limits_table,
    state.security_change_trigger,
  ];
  if (migration009Parts.some(Boolean) && !migration009Parts.every(Boolean)) {
    throw new Error(
      "Migration 202607270009 is only partially installed; refusing an automatic repair.",
    );
  }

  const migration010Parts = [
    state.outbox_email_change_column,
    state.verification_trigger,
    state.changed_alert_trigger,
  ];
  if (migration010Parts.some(Boolean) && !migration010Parts.every(Boolean)) {
    throw new Error(
      "Migration 202607270010 is only partially installed; refusing an automatic repair.",
    );
  }
  if (migration010Installed(state) && !migration009Installed(state)) {
    throw new Error(
      "Migration 202607270010 is installed without 202607270009; manual review is required.",
    );
  }

  const migration011Parts = [
    state.retarget_function,
    state.narrowed_assignee_trigger,
  ];
  if (migration011Parts.some(Boolean) && !migration011Parts.every(Boolean)) {
    throw new Error(
      "Migration 202607270011 is only partially installed; refusing an automatic repair.",
    );
  }
  if (migration011Installed(state) && !migration010Installed(state)) {
    throw new Error(
      "Migration 202607270011 is installed without 202607270010; manual review is required.",
    );
  }
  if (migration012Installed(state) && !migration009Installed(state)) {
    throw new Error(
      "Migration 202607270012 is installed without 202607270009; manual review is required.",
    );
  }
}

async function applyMigration(fileName) {
  const migrationPath = path.resolve(
    process.cwd(),
    "supabase",
    "migrations",
    fileName,
  );
  const source = await fs.readFile(migrationPath, "utf8");
  await sql.begin(async (transaction) => {
    await transaction.unsafe(
      "select pg_advisory_xact_lock(202607270009::bigint)",
    );
    await transaction.unsafe(source);
  });
  console.log(`Applied ${fileName}`);
}

try {
  let state = await schemaState();
  assertConsistent(state);
  console.log(
    JSON.stringify({
      migration009: migration009Installed(state),
      migration010: migration010Installed(state),
      migration011: migration011Installed(state),
      migration012: migration012Installed(state),
      mode: shouldApply ? "apply" : "check",
      outbox: await notificationSummary(),
    }),
  );

  if (!shouldApply) process.exitCode = 0;
  else {
    if (!migration009Installed(state)) {
      await applyMigration("202607270009_account_email_changes.sql");
      state = await schemaState();
      assertConsistent(state);
    }
    if (!migration010Installed(state)) {
      await applyMigration(
        "202607270010_account_email_change_notifications.sql",
      );
      state = await schemaState();
      assertConsistent(state);
    }

    if (!migration011Installed(state)) {
      await applyMigration(
        "202607270011_preserve_account_notification_delivery.sql",
      );
      state = await schemaState();
      assertConsistent(state);
    }
    if (!migration012Installed(state)) {
      await applyMigration(
        "202607270012_account_email_confirmation_rate_limits.sql",
      );
      state = await schemaState();
      assertConsistent(state);
    }

    if (
      !migration009Installed(state) ||
      !migration010Installed(state) ||
      !migration011Installed(state) ||
      !migration012Installed(state)
    ) {
      throw new Error(
        "Account-email migrations did not verify after applying.",
      );
    }
    const [counts] = await sql.unsafe(`
      select
        (select count(*)::integer from public.auth_email_change_requests)
          as requests,
        (select count(*)::integer from public.auth_email_change_events)
          as events,
        (select count(*)::integer from public.auth_email_change_rate_limits)
          as rate_limits,
        (select count(*)::integer
          from public.auth_email_change_confirmation_rate_limits)
          as confirmation_rate_limits
    `);
    console.log(
      JSON.stringify({
        migration009: true,
        migration010: true,
        migration011: true,
        migration012: true,
        counts,
      }),
    );
  }
} finally {
  await sql.end();
}
