import type { DatabaseSync } from "node:sqlite";

import type { PostgresClient } from "@/lib/database/postgres";

export type RuntimeDatabase = DatabaseSync | PostgresClient;

/** postgres.js clients are callable tagged-template functions. */
export function isPostgresDatabase(
  database: RuntimeDatabase,
): database is PostgresClient {
  return typeof database === "function";
}
