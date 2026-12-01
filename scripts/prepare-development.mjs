import fs from "node:fs";
import { randomBytes } from "node:crypto";

if (fs.existsSync(".env.development")) {
  console.log(
    "Using existing .env.development. Your n8n account and encryption key are preserved.",
  );
} else {
  // New installations do not depend on an existing n8n account or volume.
  const key = randomBytes(32).toString("hex");
  const secret = () => randomBytes(32).toString("hex");
  fs.writeFileSync(
    ".env.development",
    [
      "# Local-only development; do not copy these settings to production.",
      `POSTGRES_PASSWORD=${secret()}`,
      `N8N_INGESTION_SECRET=${secret()}`,
      `N8N_NOTIFICATION_SECRET=${secret()}`,
      `N8N_ENCRYPTION_KEY='${key}'`,
      "N8N_VERSION=2.31.5",
      "APP_BIND_ADDRESS=127.0.0.1",
      "APP_PORT=3000",
      "N8N_PORT=5679",
      "POSTGRES_PORT=54322",
      "DOCKER_ADMIN_EMAIL=director@local.test",
      "DOCKER_ADMIN_NAME=Local Director",
      `DOCKER_ADMIN_PASSWORD=${secret()}`,
      "",
    ].join("\n"),
    { flag: "wx" },
  );
  console.log(
    "Created private .env.development with new local secrets and a fresh n8n encryption key.",
  );
}
