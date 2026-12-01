import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import postgres from "postgres";

export const root = path.resolve(import.meta.dirname, "..");
export const configFile = path.join(root, ".env.supabase-test");

export function projectReference(connectionString) {
  let url;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error("The database connection must be a valid PostgreSQL URI.");
  }
  if (!["postgres:", "postgresql:"].includes(url.protocol))
    throw new Error(
      "Use the PostgreSQL connection string from Connect, not the HTTPS project URL.",
    );
  if (
    url.hostname.endsWith(".pooler.supabase.com") &&
    url.username.startsWith("postgres.")
  )
    return url.username.slice("postgres.".length);
  const direct = /^db\.([a-z0-9]+)\.supabase\.co$/u.exec(url.hostname);
  if (direct && url.username === "postgres") return direct[1];
  throw new Error(
    "The connection must identify a Supabase project through its host or pooler username.",
  );
}

export function readConfig() {
  if (!fs.existsSync(configFile))
    throw new Error(
      "Create .env.supabase-test first; see docs/supabase-test-copy.md.",
    );
  const config = parseEnv(fs.readFileSync(configFile, "utf8"));
  for (const key of [
    "SUPABASE_TEST_PROJECT_REF",
    "SUPABASE_SOURCE_PROJECT_REF",
  ])
    if (!/^[a-z0-9]{15,40}$/u.test(config[key] ?? ""))
      throw new Error(`Set ${key} in .env.supabase-test.`);
  if (config.SUPABASE_TEST_PROJECT_REF === config.SUPABASE_SOURCE_PROJECT_REF)
    throw new Error(
      "The test project must be different from the protected source project.",
    );
  return config;
}

export function targetConnection(config = readConfig()) {
  if (
    !config.SUPABASE_TEST_PROJECT_REF ||
    config.SUPABASE_TEST_PROJECT_REF === config.SUPABASE_SOURCE_PROJECT_REF
  )
    throw new Error(
      "The test project must be different from the protected source project.",
    );
  let value = config.SUPABASE_TEST_DATABASE_URL?.trim();
  if (!value)
    throw new Error(
      "Paste the NEW project's Session pooler URI into SUPABASE_TEST_DATABASE_URL in .env.supabase-test.",
    );
  if (value.includes("[YOUR-PASSWORD]")) {
    if (!config.SUPABASE_TEST_DATABASE_PASSWORD)
      throw new Error(
        "Set SUPABASE_TEST_DATABASE_PASSWORD to the NEW project's database password in .env.supabase-test.",
      );
    value = value.replace(
      "[YOUR-PASSWORD]",
      encodeURIComponent(config.SUPABASE_TEST_DATABASE_PASSWORD),
    );
  }
  if (projectReference(value) !== config.SUPABASE_TEST_PROJECT_REF)
    throw new Error(
      "The target database URI does not match the configured NEW test project. No connection was made.",
    );
  const url = new URL(value);
  if (
    !url.hostname.endsWith(".pooler.supabase.com") ||
    url.port !== "5432" ||
    url.pathname !== "/postgres" ||
    !url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      "Use the NEW project's Session pooler URI on port 5432, database postgres, with a populated password and no extra URL options.",
    );
  // Keep generated Docker env files safe even when a password contains quotes or dollar signs.
  url.password = encodeURIComponent(decodeURIComponent(url.password)).replace(
    /[!'()*]/gu,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const caPath = config.SUPABASE_TEST_CA_FILE?.trim();
  if (!caPath || !fs.existsSync(path.resolve(root, caPath)))
    throw new Error(
      "Download the NEW project's SSL root certificate and set SUPABASE_TEST_CA_FILE in .env.supabase-test to its path.",
    );
  const ca = fs.readFileSync(path.resolve(root, caPath), "utf8");
  if (
    !ca.includes("-----BEGIN CERTIFICATE-----") ||
    !ca.includes("-----END CERTIFICATE-----")
  )
    throw new Error(
      "The new project's SSL certificate must be a PEM certificate.",
    );
  return { url: url.toString(), ca, ref: config.SUPABASE_TEST_PROJECT_REF };
}

export function sourceConnection(config = readConfig()) {
  // Read the protected file explicitly. Never load its settings into the test app.
  const source = parseEnv(
    fs.readFileSync(path.join(root, ".env.local"), "utf8"),
  );
  const value = source.SUPABASE_DATABASE_URL;
  if (projectReference(value) !== config.SUPABASE_SOURCE_PROJECT_REF)
    throw new Error(
      ".env.local no longer matches the protected source project. Stop and verify the source before copying.",
    );
  const url = new URL(value);
  if (url.hostname.endsWith(".pooler.supabase.com")) url.port = "5432";
  if (
    url.port !== "5432" ||
    url.pathname !== "/postgres" ||
    url.search ||
    url.hash
  )
    throw new Error(
      "The source export requires a direct or session-pooler connection on port 5432.",
    );
  const ca = Buffer.from(
    source.SUPABASE_CA_CERT_BASE64 ?? "",
    "base64",
  ).toString("utf8");
  if (!ca.includes("-----BEGIN CERTIFICATE-----"))
    throw new Error("The protected source's SSL certificate is missing.");
  return { url: url.toString(), ca, ref: config.SUPABASE_SOURCE_PROJECT_REF };
}

export function connect(connection) {
  return postgres(connection.url, {
    max: 1,
    prepare: false,
    connect_timeout: 15,
    idle_timeout: 5,
    ssl: {
      ca: connection.ca,
      rejectUnauthorized: true,
      servername: new URL(connection.url).hostname,
    },
    onnotice: () => {},
  });
}

export async function inspectDatabase(sql) {
  return sql.begin("read only", async (tx) => {
    const [server] =
      await tx`select current_database() as database, current_setting('server_version') as version, current_setting('transaction_read_only') as read_only`;
    const tables =
      await tx`select tablename from pg_tables where schemaname='public' order by tablename`;
    const [history] =
      await tx`select to_regclass('supabase_migrations.schema_migrations') is not null as present`;
    const migrations = history.present
      ? await tx`select version from supabase_migrations.schema_migrations order by version`
      : [];
    const [automation] =
      await tx`select exists(select 1 from pg_extension where extname='pg_cron') as has_cron,
      exists(select 1 from pg_extension where extname='pg_net') as has_pg_net`;
    return {
      server,
      tables: tables.map((t) => t.tablename),
      migrations: migrations.map((m) => m.version),
      automation,
    };
  });
}
