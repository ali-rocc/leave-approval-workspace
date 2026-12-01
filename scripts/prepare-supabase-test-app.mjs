import fs from "node:fs";
import path from "node:path";
import {
  readConfig,
  targetConnection,
  connect,
  inspectDatabase,
  root,
} from "./supabase-test-config.mjs";

async function main() {
  const config = readConfig();
  const target = targetConnection(config);
  const sql = connect(target);
  try {
    const state = await inspectDatabase(sql);
    const expected = fs
      .readdirSync(path.join(root, "supabase/migrations"))
      .filter((f) => f.endsWith(".sql"))
      .map((f) => f.split("_")[0]);
    const missing = expected.filter((v) => !state.migrations.includes(v));
    if (missing.length)
      throw new Error(
        `Test database needs the reviewed migrations first: ${missing.join(", ")}.`,
      );
    for (const key of ["N8N_INGESTION_SECRET", "N8N_NOTIFICATION_SECRET"])
      if (!/^[a-f0-9]{64}$/u.test(config[key] ?? ""))
        throw new Error(
          `Generate a separate test-only ${key} in .env.supabase-test.`,
        );
    const url = new URL(target.url);
    // The persistent Docker app uses session mode, which supports concurrent
    // postgres.js reads. Shared transaction mode cannot handle pipelining.
    url.port = "5432";
    const output = path.join(root, ".local-development/supabase-test");
    fs.mkdirSync(output, { recursive: true });
    const values = {
      LOCAL_DOCKER_DEPLOYMENT: "true",
      SUPABASE_TEST_PROJECT_REF: target.ref,
      SUPABASE_SOURCE_PROJECT_REF: config.SUPABASE_SOURCE_PROJECT_REF,
      SUPABASE_DATABASE_URL: url.toString(),
      SUPABASE_CA_CERT_BASE64: Buffer.from(target.ca).toString("base64"),
      APP_BASE_URL: "http://127.0.0.1:3001",
      APP_TIME_ZONE: "Asia/Riyadh",
      ENABLE_EMPLOYEE_DEPARTMENT_EDITING: "true",
      ENABLE_REQUEST_QUEUE_TOOLS: "true",
      ENABLE_SERVICE_LEAVE: "true",
      N8N_INGESTION_SECRET: config.N8N_INGESTION_SECRET,
      N8N_NOTIFICATION_SECRET: config.N8N_NOTIFICATION_SECRET,
      N8N_NOTIFICATION_WEBHOOK_URL:
        "http://n8n:5678/webhook/test-mailpit-notifications",
    };
    fs.writeFileSync(
      path.join(output, "mail-capture.env"),
      Object.entries({
        SUPABASE_TEST_MAIL_CAPTURE: "true",
        SUPABASE_TEST_PROJECT_REF: target.ref,
        SUPABASE_SOURCE_PROJECT_REF: config.SUPABASE_SOURCE_PROJECT_REF,
        N8N_NOTIFICATION_SECRET: config.N8N_NOTIFICATION_SECRET,
      })
        .map(([k, v]) => `${k}='${v}'`)
        .join("\n") + "\n",
      { mode: 0o600 },
    );
    fs.writeFileSync(
      path.join(output, "runtime.env"),
      Object.entries(values)
        .map(([k, v]) => `${k}='${v}'`)
        .join("\n") + "\n",
      { mode: 0o600 },
    );
    console.log(
      "Prepared the isolated test app at http://127.0.0.1:3001. Email is captured in Mailpit at http://127.0.0.1:8026 with test recipients. Production settings are unchanged.",
    );
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((error) => {
  console.error(
    error.name === "PostgresError"
      ? `Test preparation failed (PostgreSQL ${error.code}).`
      : error.message.replace(
          /postgres(?:ql)?:\/\/[^\s]+/gu,
          "[redacted connection]",
        ),
  );
  process.exitCode = 1;
});
