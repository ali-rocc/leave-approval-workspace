import { execFileSync } from "node:child_process";
import { repairDevelopmentWebhook } from "./repair-development-webhooks.mjs";
import "./prepare-development-n8n.mjs";

const container = "leave-approval-workspace-n8n-1";
const useMailpit = process.argv.includes("--mailpit");
// Check the exact development instance before importing or disabling anything.
const [instance] = JSON.parse(
  execFileSync("docker", ["inspect", container], { encoding: "utf8" }),
);
if (
  !instance.NetworkSettings.Ports["5678/tcp"]?.some(
    (port) => port.HostPort === "5679",
  )
)
  throw new Error("Expected the development n8n binding on port 5679");
const checkApp =
  "const u=new URL(process.env.SUPABASE_DATABASE_URL); if(u.hostname!=='postgres')process.exit(1);";
execFileSync("docker", [
  "exec",
  "leave-approval-workspace-app-1",
  "node",
  "-e",
  checkApp,
]);
const readProject =
  "const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync('/home/node/.n8n/database.sqlite',{readOnly:true}); process.stdout.write(JSON.stringify(db.prepare(\"select id from project where type='personal'\").all()));";
const projects = JSON.parse(
  execFileSync("docker", ["exec", container, "node", "-e", readProject], {
    encoding: "utf8",
  }),
);
const readWorkflows =
  "const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync('/home/node/.n8n/database.sqlite',{readOnly:true}); process.stdout.write(JSON.stringify(db.prepare('select id,active from workflow_entity').all()));";
const existing = JSON.parse(
  execFileSync("docker", ["exec", container, "node", "-e", readWorkflows], {
    encoding: "utf8",
  }),
);
if (
  !useMailpit &&
  !process.argv.includes("--replace") &&
  existing.some((w) =>
    ["DevUnifiedTriggerV2", "DevGmailEmailV2"].includes(w.id),
  )
)
  throw new Error(
    "Development Gmail workflows already exist. Edit them in n8n; --replace explicitly resets their sheet and Google credential selections.",
  );
if (projects.length !== 1)
  throw new Error(
    "Expected one personal project in local n8n. Import the files manually into the intended project.",
  );
const run = (...args) => execFileSync("docker", args, { stdio: "inherit" });
run(
  "cp",
  ".local-development/n8n/credentials.json",
  `${container}:/tmp/v2-local-credentials.json`,
);
run(
  "cp",
  ".local-development/n8n/workflows.json",
  `${container}:/tmp/v2-local-workflows.json`,
);
try {
  run(
    "exec",
    container,
    "n8n",
    "import:credentials",
    "--input=/tmp/v2-local-credentials.json",
    `--projectId=${projects[0].id}`,
  );
  run(
    "exec",
    container,
    "n8n",
    "import:workflow",
    "--input=/tmp/v2-local-workflows.json",
    `--projectId=${projects[0].id}`,
  );
  for (const old of existing.filter(
    (w) =>
      w.active &&
      (useMailpit
        ? ["DevGmailEmailV2", "DevUnifiedTriggerV2"]
        : ["DevCapturedEmailV2", "DurableSheetIntakeV2"]
      ).includes(w.id),
  ))
    run("exec", container, "n8n", "unpublish:workflow", `--id=${old.id}`);
  repairDevelopmentWebhook(
    useMailpit ? "DevGmailEmailV2" : "DevCapturedEmailV2",
  );
  for (const id of [
    ...(useMailpit ? ["DevCapturedEmailV2"] : []),
    "DurableRecoveryV2",
    "DevFixtureIntakeV2",
  ])
    run("exec", container, "n8n", "publish:workflow", `--id=${id}`);
} finally {
  run(
    "exec",
    "--user",
    "0",
    container,
    "node",
    "-e",
    "const fs=require('node:fs'); for(const p of ['/tmp/v2-local-credentials.json','/tmp/v2-local-workflows.json']) fs.rmSync(p,{force:true});",
  );
}
run("restart", container);
console.log(
  useMailpit
    ? "Local recovery, synthetic intake and Mailpit capture are active. Google Sheets remains inactive."
    : "Development recovery and synthetic tests are active. Mailpit delivery is disabled. The adapted Sheets Trigger and Gmail workflows are imported but inactive until you connect Google credentials and select the development sheet.",
);
