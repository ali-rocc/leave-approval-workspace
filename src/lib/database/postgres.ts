import "server-only";

import postgres from "postgres";

import { getPostgresEnvironment } from "@/lib/config/env";

export type PostgresClient = ReturnType<typeof postgres>;
export type PostgresTransaction = postgres.TransactionSql;

const globalPostgres = globalThis as typeof globalThis & {
  leaveCalendarPostgres?: PostgresClient;
};

function decodeCertificate(base64Certificate: string): string {
  return Buffer.from(base64Certificate, "base64").toString("utf8");
}

function createPostgresClient(): PostgresClient {
  const { SUPABASE_CA_CERT_BASE64, SUPABASE_DATABASE_URL } =
    getPostgresEnvironment();
  const hostname = new URL(SUPABASE_DATABASE_URL).hostname.toLowerCase();
  const isLocal =
    ["localhost", "127.0.0.1", "::1", "[::1]", "host.docker.internal"].includes(
      hostname,
    ) ||
    (process.env.LOCAL_DOCKER_DEPLOYMENT === "true" && hostname === "postgres");
  if (!isLocal && !SUPABASE_CA_CERT_BASE64) {
    console.warn(
      "SUPABASE_CA_CERT_BASE64 is not configured; database TLS certificate verification is disabled for local development compatibility.",
    );
  }

  return postgres(SUPABASE_DATABASE_URL, {
    // Supabase's transaction pooler does not support named prepared statements.
    prepare: false,
    // Keep the pool small for Vercel, but allow concurrent page/session reads
    // so one slow request cannot starve login or another browser tab.
    max: 4,
    idle_timeout: 20,
    connect_timeout: 10,
    // Supabase accepts unencrypted database connections unless enforcement is
    // enabled. Never rely on the copied URI to opt in implicitly.
    ssl: isLocal
      ? false
      : SUPABASE_CA_CERT_BASE64
        ? {
            ca: decodeCertificate(SUPABASE_CA_CERT_BASE64),
            rejectUnauthorized: true,
            servername: hostname,
          }
        : "require",
  });
}

function ensurePostgresClient(): PostgresClient {
  globalPostgres.leaveCalendarPostgres ??= createPostgresClient();
  return globalPostgres.leaveCalendarPostgres;
}

/**
 * Return the process-local Supabase Postgres client. Use `sql.begin(...)` for
 * atomic workflows; postgres.js automatically binds the transaction client.
 */
export async function getPostgresClient(): Promise<PostgresClient> {
  // postgres.js owns connection liveness and opens replacement sockets after
  // disconnects. A separate preflight query adds a second network round trip
  // to every cold request and, if it times out, ending the shared client can
  // destroy unrelated mutations already using the same pool.
  return ensurePostgresClient();
}

/** Close the cached connection in scripts and tests that need a clean exit. */
export async function closePostgresClient(): Promise<void> {
  const client = globalPostgres.leaveCalendarPostgres;
  delete globalPostgres.leaveCalendarPostgres;
  if (!client) return;

  await client.end({ timeout: 5 });
}
