import "server-only";

import {
  getPostgresClient,
  type PostgresClient,
} from "@/lib/database/postgres";

/**
 * Application database entry point. Production and local app traffic now use
 * Supabase Postgres; the legacy SQLite files remain only as isolated test
 * fixtures while the transition is verified.
 */
export async function getDatabase(): Promise<PostgresClient> {
  return getPostgresClient();
}
