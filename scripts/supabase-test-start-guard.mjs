import { spawn } from "node:child_process";

try {
  const url = new URL(process.env.SUPABASE_DATABASE_URL);
  const testRef = process.env.SUPABASE_TEST_PROJECT_REF;
  const sourceRef = process.env.SUPABASE_SOURCE_PROJECT_REF;
  if (
    !testRef ||
    !sourceRef ||
    testRef === sourceRef ||
    url.username !== `postgres.${testRef}` ||
    !url.hostname.endsWith(".pooler.supabase.com") ||
    url.port !== "5432" ||
    url.pathname !== "/postgres" ||
    !process.env.SUPABASE_CA_CERT_BASE64 ||
    process.env.APP_BASE_URL !== "http://127.0.0.1:3001" ||
    process.env.N8N_NOTIFICATION_WEBHOOK_URL !==
      "http://n8n:5678/webhook/test-mailpit-notifications"
  )
    throw new Error("guard failed");
} catch {
  console.error(
    "Test stack refused to start: its project, URL, TLS or notification isolation configuration is invalid.",
  );
  process.exit(1);
}
const child = spawn(process.execPath, ["server.js"], { stdio: "inherit" });
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, () => child.kill(signal));
child.on("error", () => process.exit(1));
child.on("exit", (code) => process.exit(code ?? 1));
