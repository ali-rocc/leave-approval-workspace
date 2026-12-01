import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
const action = process.argv[2] ?? "start";
if (!["prepare", "start", "stop"].includes(action))
  throw new Error("Use prepare, start or stop");
if (!fs.existsSync(".env.demo")) {
  const secret = () => randomBytes(32).toString("hex");
  fs.writeFileSync(
    ".env.demo",
    [
      "# Synthetic local demo only. Never commit this file.",
      "DEMO_PORT=3100",
      "DEMO_DATABASE_PORT=55432",
      `POSTGRES_PASSWORD=${secret()}`,
      `N8N_INGESTION_SECRET=${secret()}`,
      `N8N_NOTIFICATION_SECRET=${secret()}`,
      `DOCKER_ADMIN_PASSWORD=${secret()}`,
      "",
    ].join("\n"),
    { flag: "wx", mode: 0o600 },
  );
}
console.log(
  "Demo sign-in: director@example.test. Temporary password: DOCKER_ADMIN_PASSWORD in .env.demo.",
);
if (action !== "prepare") {
  // Explicit project, compose file and env file prevent reuse of another stack.
  const result = spawnSync(
    "docker",
    [
      "compose",
      "--project-name",
      "leave-approval-demo",
      "--env-file",
      ".env.demo",
      "-f",
      "compose.demo.yaml",
      ...(action === "start"
        ? ["up", "-d", "--build", "--wait", "--wait-timeout", "300"]
        : ["down"]),
    ],
    { stdio: "inherit" },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
  if (!process.exitCode && action === "start")
    console.log(
      "Open http://localhost:3100 (or your DEMO_PORT). Change the temporary password when prompted.",
    );
}
