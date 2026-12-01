import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  readConfig,
  sourceConnection,
  targetConnection,
  connect,
  inspectDatabase,
  root,
} from "./supabase-test-config.mjs";

function pgTool(connection, folder, program, args, readOnly = false) {
  const url = new URL(connection.url);
  const certificateFile = readOnly ? "source-ca.crt" : "target-ca.crt";
  fs.writeFileSync(path.join(folder, certificateFile), connection.ca, {
    mode: 0o600,
  });
  const environment = {
    PGHOST: url.hostname,
    PGPORT: url.port,
    PGDATABASE: "postgres",
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGSSLMODE: "verify-full",
    PGSSLROOTCERT: `/transfer/${certificateFile}`,
    PGCONNECT_TIMEOUT: "15",
    PGOPTIONS: `${readOnly ? "-c default_transaction_read_only=on " : ""}-c statement_timeout=300000`,
  };
  try {
    return execFileSync(
      "docker",
      [
        "run",
        "--rm",
        "--mount",
        `type=bind,source=${folder},target=/transfer`,
        ...Object.keys(environment).flatMap((name) => ["--env", name]),
        "postgres:17-alpine",
        program,
        ...args,
      ],
      {
        env: { ...process.env, ...environment },
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 360_000,
      },
    );
  } catch (error) {
    // pg_restore errors can include row contents; retain diagnostics only in the private backup folder.
    fs.writeFileSync(
      path.join(folder, `${program}-error.log`),
      String(error.stderr ?? error.message),
      { mode: 0o600 },
    );
    throw new Error(
      `${program} failed. Private diagnostics are in ${path.relative(root, folder)}. No source write was attempted.`,
    );
  }
}

function identifier(value) {
  return '"' + value.replaceAll('"', '""') + '"';
}

async function fingerprints(tx, tableNames, excludeSessions = false) {
  await tx`set local time zone 'UTC'`;
  const result = {};
  for (const table of tableNames) {
    if (excludeSessions && table === "auth_sessions") {
      result[table] = {
        count: "0",
        checksum: "d41d8cd98f00b204e9800998ecf8427e",
      };
      continue;
    }
    const [row] = await tx.unsafe(
      `select count(*)::text as count, md5(coalesce(string_agg(md5(to_jsonb(t)::text), '' order by md5(to_jsonb(t)::text)),'')) as checksum from public.${identifier(table)} t`,
    );
    result[table] = row;
  }
  return result;
}

async function main() {
  const config = readConfig();
  const source = sourceConnection(config);
  const target = targetConnection(config);
  if (source.ref === target.ref)
    throw new Error("Source and target must be different projects.");
  const sourceSql = connect(source);
  const targetSql = connect(target);
  try {
    const sourceState = await inspectDatabase(sourceSql);
    const targetState = await inspectDatabase(targetSql);
    if (
      !sourceState.server.version.startsWith("17.") ||
      !targetState.server.version.startsWith("17.")
    )
      throw new Error(
        "This reviewed copy helper requires PostgreSQL 17 on both projects. Review the pg_dump image version before using another major version.",
      );
    if (
      !sourceState.tables.includes("leave_requests") ||
      !sourceState.tables.includes("users") ||
      sourceState.migrations.length === 0
    )
      throw new Error(
        "The source does not have the expected application tables and migration history.",
      );
    if (sourceState.automation.has_cron || sourceState.automation.has_pg_net)
      throw new Error(
        "Review source database automation before cloning; this helper expects no pg_cron or pg_net extensions.",
      );
    const targetObjects = await targetSql.begin(
      "read only",
      async (tx) => tx`
      select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname in ('public','supabase_migrations') and c.relkind in ('r','p','v','m','f','S')`,
    );
    if (targetObjects.length || targetState.migrations.length)
      throw new Error(
        "The target already has application objects or migration history. Nothing will be overwritten; use an empty test project.",
      );
    const [targetSchemas] =
      await targetSql`select array_agg(nspname) as names from pg_namespace where nspname in ('public','supabase_migrations')`;
    const plan = {
      sourceProject: source.ref,
      targetProject: target.ref,
      publicTables: sourceState.tables.length,
      sourceMigrations: sourceState.migrations,
      excludeSessionData: true,
      notifications: "disconnected",
    };
    console.log(JSON.stringify({ plan }, null, 2));
    if (!process.argv.includes("--copy")) {
      console.log(
        "Read-only checks passed. Run with --copy to restore into the verified empty NEW project.",
      );
      return;
    }
    const folder = path.join(
      root,
      ".local-backups",
      `supabase-test-${Date.now()}`,
    );
    fs.mkdirSync(folder, { recursive: true });
    let original;
    await sourceSql.begin(
      "isolation level repeatable read read only",
      async (tx) => {
        const [snapshot] =
          await tx`select pg_export_snapshot() as id, current_setting('transaction_read_only') as read_only`;
        if (snapshot.read_only !== "on")
          throw new Error("Source snapshot must be read-only.");
        original = await fingerprints(tx, sourceState.tables, true);
        console.log(
          "Exporting the source application tables from a consistent read-only snapshot.",
        );
        pgTool(
          source,
          folder,
          "pg_dump",
          [
            "--format=custom",
            "--no-owner",
            "--no-publications",
            "--no-subscriptions",
            "--schema=public",
            "--schema=supabase_migrations",
            "--exclude-table-data=public.auth_sessions",
            `--snapshot=${snapshot.id}`,
            "--file=/transfer/source.dump",
          ],
          true,
        );
      },
    );
    // A new Supabase project already owns public. Do not drop or recreate existing schemas.
    const contents = pgTool(target, folder, "pg_restore", [
      "--list",
      "/transfer/source.dump",
    ]);
    const schemas = new Set(targetSchemas.names ?? []);
    const restoreList = contents
      .split("\n")
      .filter((line) => {
        // Supabase owns this role; postgres cannot alter its defaults. Keep the
        // new project's managed defaults while restoring application object ACLs.
        if (/^\d+; \d+ \d+ DEFAULT ACL .* supabase_admin\s*$/u.test(line))
          return false;
        const match = /^\d+; \d+ \d+ SCHEMA - (\S+) /u.exec(line);
        return !match || !schemas.has(match[1]);
      })
      .join("\n");
    fs.writeFileSync(path.join(folder, "restore.list"), restoreList, {
      mode: 0o600,
    });
    fs.writeFileSync(
      path.join(folder, "snapshot.json"),
      JSON.stringify({ ...plan, fingerprints: original }, null, 2),
      { mode: 0o600 },
    );
    console.log("Restoring only into the new test project in one transaction.");
    pgTool(target, folder, "pg_restore", [
      "--dbname=postgres",
      "--single-transaction",
      "--exit-on-error",
      "--no-owner",
      "--no-publications",
      "--no-subscriptions",
      "--use-list=/transfer/restore.list",
      "/transfer/source.dump",
    ]);
    const restored = await targetSql.begin("read only", async (tx) =>
      fingerprints(tx, sourceState.tables),
    );
    for (const table of sourceState.tables) {
      if (JSON.stringify(restored[table]) !== JSON.stringify(original[table]))
        throw new Error(
          `Restored table verification failed for ${table}. The new app has not been started.`,
        );
    }
    // Target-only isolation. Keep old sent-mail history; prevent old pending jobs/tokens being reused.
    const isolation = await targetSql.begin(async (tx) => {
      const jobs =
        await tx`update public.notification_outbox set status='cancelled', claimed_at=null, claimed_by=null,
        lease_token=null, lease_expires_at=null, last_error='Copied to isolated test project; delivery disabled'
        where status in ('queued','processing','failed') returning id`;
      const changes =
        await tx`update public.auth_email_change_requests set cancelled_at=now()
        where confirmed_at is null and cancelled_at is null returning id`;
      return {
        cancelledCopiedNotifications: jobs.length,
        cancelledCopiedEmailChanges: changes.length,
      };
    });
    const output = path.join(root, ".local-development/supabase-test");
    fs.mkdirSync(output, { recursive: true });
    const report = {
      ...plan,
      ...isolation,
      copiedAt: new Date().toISOString(),
      backupDirectory: path.relative(root, folder),
      verifiedTables: sourceState.tables.length,
      sourceWrites: 0,
    };
    fs.writeFileSync(
      path.join(output, "copy-report.json"),
      JSON.stringify(report, null, 2),
      { mode: 0o600 },
    );
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await Promise.allSettled([
      sourceSql.end({ timeout: 5 }),
      targetSql.end({ timeout: 5 }),
    ]);
  }
}

main().catch((error) => {
  console.error(
    error.name === "PostgresError"
      ? `Copy failed (PostgreSQL ${error.code}).`
      : error.message.replace(
          /postgres(?:ql)?:\/\/[^\s]+/gu,
          "[redacted connection]",
        ),
  );
  process.exitCode = 1;
});
