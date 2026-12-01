import {
  readConfig,
  sourceConnection,
  targetConnection,
  connect,
  inspectDatabase,
} from "./supabase-test-config.mjs";

async function main() {
  const config = readConfig();
  const sourceOnly = process.argv.includes("--source-only");
  const connections = sourceOnly
    ? [["protected-source", sourceConnection(config)]]
    : [["new-test", targetConnection(config)]];
  for (const [label, connection] of connections) {
    const sql = connect(connection);
    try {
      console.log(
        JSON.stringify(
          {
            label,
            projectRef: connection.ref,
            ...(await inspectDatabase(sql)),
          },
          null,
          2,
        ),
      );
    } finally {
      await sql.end({ timeout: 5 });
    }
  }
}

main().catch((error) => {
  // Connection errors can contain internal addresses. Never print connection strings or passwords.
  const safeCodes = new Set([
    "ENOTFOUND",
    "EACCES",
    "EPERM",
    "ECONNREFUSED",
    "CONNECT_TIMEOUT",
    "28P01",
    "3D000",
    "CERT_HAS_EXPIRED",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  ]);
  if (safeCodes.has(error.code))
    console.error(
      `Database check failed (${error.code}). Check the connection, password, certificate and network access.`,
    );
  else if (error.name === "PostgresError")
    console.error(
      `Database check failed (PostgreSQL ${error.code ?? "unknown"}).`,
    );
  else
    console.error(
      error.message.replace(
        /postgres(?:ql)?:\/\/[^\s]+/gu,
        "[redacted connection]",
      ),
    );
  process.exitCode = 1;
});
