import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { parseEnv } from "node:util";
import postgres from "postgres";
import {
  connect,
  readConfig,
  root,
  targetConnection,
} from "./supabase-test-config.mjs";

// Add separate test workflows; never reimport or retarget the existing demo.
const container = "leave-approval-workspace-n8n-1";
const appContainer = "leave-calendar-supabase-test-app-1";
const origin = "http://host.docker.internal:3001";
const sourceId = "supabase-test-unified-form";
const intakeId = "SupabaseTestIntakeV2";
const recoveryId = "SupabaseTestRecoveryV2";
const signingId = "SupabaseTestSigningV2";
const signingName = "TEST - Supabase Intake Signing";
const output = path.join(root, ".local-development/supabase-test/n8n");
const apply = process.argv.includes("--apply");
const docker = (...args) =>
  execFileSync("docker", args, { encoding: "utf8", maxBuffer: 4_000_000 });
const inside = (name, code) =>
  execFileSync("docker", ["exec", "-i", name, "node"], {
    input: code,
    encoding: "utf8",
    maxBuffer: 4_000_000,
  });
const digest = (value) => createHash("sha256").update(value).digest("hex");
const readN8n = () =>
  JSON.parse(
    inside(
      container,
      `
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync('/home/node/.n8n/database.sqlite',{readOnly:true});
  const workflows=db.prepare('select id,name,active,activeVersionId,versionId,nodes,connections,settings,staticData from workflow_entity').all();
  const original=workflows.find(w=>w.id==='DevUnifiedTriggerV2');
  const published=original?.activeVersionId ? db.prepare('select nodes,connections from workflow_history where versionId=? and workflowId=?').get(original.activeVersionId,original.id) : null;
  const owner=db.prepare("select projectId from shared_workflow where workflowId=? and role='workflow:owner'").get('DevUnifiedTriggerV2');
  const credentials=db.prepare('select id,type from credentials_entity').all();
  console.log(JSON.stringify({workflows,published,owner,credentials})); db.close();
`,
    ),
  );

function cloneIntake(installed, published) {
  if (!installed?.active || !published)
    throw new Error("The existing development intake must be published first.");
  const nodes = JSON.parse(published.nodes);
  const trigger = nodes.find(
    (n) =>
      n.name === "Google Sheets Trigger" &&
      n.type === "n8n-nodes-base.googleSheetsTrigger",
  );
  if (
    !trigger?.credentials?.googleSheetsTriggerOAuth2Api?.id ||
    trigger.parameters.event !== "rowAdded"
  )
    throw new Error(
      "Expected the connected development Google Sheets row-added trigger.",
    );
  const allowed = new Set(
    ["googleSheetsTrigger", "if", "code", "crypto", "httpRequest", "noOp"].map(
      (n) => `n8n-nodes-base.${n}`,
    ),
  );
  if (
    nodes.length !== 12 ||
    nodes.some((n) => !allowed.has(n.type) || n.disabled || n.webhookId)
  )
    throw new Error(
      "The installed intake graph changed; review it before cloning.",
    );
  for (const kind of ["Leave", "Excuse"]) {
    const projection = nodes.find(
      (n) =>
        n.name === `Normalize & Validate ${kind}` &&
        n.type === "n8n-nodes-base.code",
    );
    const oldSource = 'sourceId: "development-unified-form"';
    if (!projection?.parameters.jsCode.includes(oldSource))
      throw new Error("Unexpected development source projection.");
    projection.parameters.jsCode = projection.parameters.jsCode.replaceAll(
      oldSource,
      `sourceId: "${sourceId}"`,
    );
    const hmac = nodes.find(
      (n) =>
        n.name === `HMAC ${kind} SHA-256` && n.type === "n8n-nodes-base.crypto",
    );
    hmac.credentials = { crypto: { id: signingId, name: signingName } };
    const post = nodes.find(
      (n) =>
        n.name === `POST ${kind} Request` &&
        n.type === "n8n-nodes-base.httpRequest",
    );
    if (
      post?.parameters.url !==
      "http://app:3000/api/v1/integrations/n8n/intake/submissions"
    )
      throw new Error("Unexpected development intake endpoint.");
    post.parameters.url = `${origin}/api/v1/integrations/n8n/intake/submissions`;
    post.notes =
      "Receives and validates responses in the isolated Supabase test app on port 3001. Email is captured in the isolated test Mailpit inbox.";
  }
  const staticData = JSON.parse(installed.staticData || "{}");
  const cursor = staticData["node:Google Sheets Trigger"];
  if (
    !Number.isInteger(cursor?.lastIndexChecked) ||
    cursor.documentId !== trigger.parameters.documentId.value ||
    String(cursor.sheetId) !== String(trigger.parameters.sheetName.value)
  )
    throw new Error(
      "A matching saved development trigger checkpoint is required to avoid replaying old rows.",
    );
  return {
    id: intakeId,
    name: "TEST - Supabase - Unified Leave + Excuse Intake",
    active: false,
    nodes,
    connections: JSON.parse(published.connections),
    staticData,
    pinData: {},
    settings: {
      executionOrder: "v1",
      timezone: "Asia/Riyadh",
      saveDataSuccessExecution: "all",
      saveDataErrorExecution: "all",
      saveManualExecutions: true,
    },
  };
}

async function main() {
  const config = readConfig();
  const target = targetConnection(config);
  if (!/^[a-f0-9]{64}$/.test(config.N8N_INGESTION_SECRET ?? ""))
    throw new Error("The separate test ingestion secret is missing.");
  const [instance] = JSON.parse(docker("inspect", container));
  if (
    !instance.NetworkSettings.Ports["5678/tcp"]?.some(
      (p) => p.HostPort === "5679",
    )
  )
    throw new Error("Expected local development n8n on port 5679.");
  const [app] = JSON.parse(docker("inspect", appContainer));
  if (
    !app.NetworkSettings.Ports["3000/tcp"]?.some(
      (p) => p.HostIp === "127.0.0.1" && p.HostPort === "3001",
    )
  )
    throw new Error("Expected the separate test app on loopback port 3001.");
  inside(
    appContainer,
    `
    const u=new URL(process.env.SUPABASE_DATABASE_URL);
    if(u.username!==${JSON.stringify(`postgres.${target.ref}`)} || !u.hostname.endsWith('.pooler.supabase.com') || process.env.APP_BASE_URL!=='http://127.0.0.1:3001' || process.env.N8N_NOTIFICATION_WEBHOOK_URL!=='http://n8n:5678/webhook/test-mailpit-notifications' || require('node:crypto').createHash('sha256').update(process.env.N8N_INGESTION_SECRET).digest('hex')!==${JSON.stringify(digest(config.N8N_INGESTION_SECRET))}) throw new Error('Test app connection or notification isolation does not match');
  `,
  );
  inside(
    container,
    `fetch('${origin}/api/health',{signal:AbortSignal.timeout(10000)}).then(r=>{if(!r.ok)throw new Error('Unhealthy test app')}).catch(()=>{process.exitCode=1});`,
  );
  const state = readN8n();
  if (
    state.workflows.some((w) => [intakeId, recoveryId].includes(w.id)) ||
    state.credentials.some((c) => c.id === signingId)
  )
    throw new Error(
      "Test intake is already installed or partially installed. Review it in n8n; this helper will not overwrite its checkpoint or credentials.",
    );
  if (!state.owner?.projectId)
    throw new Error("The development workflow owner project was not found.");
  const installed = state.workflows.find((w) => w.id === "DevUnifiedTriggerV2");
  const intake = cloneIntake(installed, state.published);
  const trigger = intake.nodes.find(
    (n) => n.type === "n8n-nodes-base.googleSheetsTrigger",
  );
  const recovery = JSON.parse(
    fs.readFileSync(
      path.join(root, "n8n-local/v2/recover-submissions.json"),
      "utf8",
    ),
  );
  recovery.id = recoveryId;
  recovery.name = "TEST - Supabase - Recover Saved Submissions";
  recovery.active = false;
  recovery.settings = structuredClone(intake.settings);
  recovery.nodes.find((n) => n.name === "Configuration").parameters.jsCode =
    `return [{json: {appOrigin: ${JSON.stringify(origin)}}}];`;
  for (const node of recovery.nodes)
    if (node.type === "n8n-nodes-base.crypto")
      node.credentials = { crypto: { id: signingId, name: signingName } };

  // Only read the original Docker demo's source metadata, never .env.local.
  const development = parseEnv(
    fs.readFileSync(path.join(root, ".env.development"), "utf8"),
  );
  const demo = postgres({
    host: "127.0.0.1",
    port: 54322,
    database: "leave_calendar",
    username: "leave_calendar",
    password: development.POSTGRES_PASSWORD,
    max: 1,
    prepare: false,
    connect_timeout: 10,
  });
  let source;
  try {
    [source] = await demo.begin(
      "read only",
      (tx) =>
        tx`select spreadsheet_id,worksheet_id,source_kind,header_row,intake_mode,date_order,is_active from public.intake_sources where id='development-unified-form'`,
    );
  } finally {
    await demo.end({ timeout: 5 });
  }
  if (
    !source?.is_active ||
    source.intake_mode !== "trigger" ||
    source.source_kind !== "unified" ||
    source.spreadsheet_id !== trigger.parameters.documentId.value ||
    source.worksheet_id !== String(trigger.parameters.sheetName.value)
  )
    throw new Error(
      "The development source and selected Google sheet do not match.",
    );
  const sql = connect(target);
  try {
    const [existing] =
      await sql`select * from public.intake_sources where id=${sourceId}`;
    if (
      existing &&
      (existing.spreadsheet_id !== source.spreadsheet_id ||
        existing.worksheet_id !== source.worksheet_id ||
        existing.date_order !== source.date_order ||
        existing.intake_mode !== "trigger" ||
        existing.source_kind !== "unified" ||
        !existing.is_active)
    )
      throw new Error(
        "A conflicting test source already exists; no changes made.",
      );
    console.log(
      JSON.stringify({
        mode: apply ? "apply" : "plan",
        projectRef: target.ref,
        app: "http://127.0.0.1:3001",
        workflows: [intakeId, recoveryId],
        sourceId,
        dateOrder: source.date_order,
        savedRowCheckpoint:
          intake.staticData["node:Google Sheets Trigger"].lastIndexChecked,
        testEmailDelivery: "mailpit",
        existingWorkflows: "preserved",
      }),
    );
    if (!apply) return;
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(
      path.join(output, "existing-workflows-before.json"),
      JSON.stringify(state.workflows, null, 2),
      { flag: "wx", mode: 0o600 },
    );
    fs.writeFileSync(
      path.join(output, "workflows.json"),
      JSON.stringify([intake, recovery], null, 2),
      { mode: 0o600 },
    );
    const credentialPath = path.join(
      output,
      "temporary-signing-credential.json",
    );
    fs.writeFileSync(
      credentialPath,
      JSON.stringify([
        {
          id: signingId,
          name: signingName,
          type: "crypto",
          data: { hmacSecret: config.N8N_INGESTION_SECRET },
        },
      ]),
      { flag: "wx", mode: 0o600 },
    );
    try {
      if (!existing)
        await sql`insert into public.intake_sources (id,name,spreadsheet_id,worksheet_id,source_kind,header_row,first_row,next_row,intake_mode,date_order) values (${sourceId},'Supabase test request form',${source.spreadsheet_id},${source.worksheet_id},'unified',${source.header_row},${source.header_row + 1},${source.header_row + 1},'trigger',${source.date_order})`;
      docker(
        "cp",
        credentialPath,
        `${container}:/tmp/supabase-test-signing.json`,
      );
      docker(
        "cp",
        path.join(output, "workflows.json"),
        `${container}:/tmp/supabase-test-intake-workflows.json`,
      );
      docker(
        "exec",
        container,
        "n8n",
        "import:credentials",
        "--input=/tmp/supabase-test-signing.json",
        `--projectId=${state.owner.projectId}`,
      );
      docker(
        "exec",
        container,
        "n8n",
        "import:workflow",
        "--input=/tmp/supabase-test-intake-workflows.json",
        `--projectId=${state.owner.projectId}`,
      );
      const imported = readN8n();
      for (const id of [intakeId, recoveryId])
        if (!imported.workflows.some((w) => w.id === id))
          throw new Error(
            "The test workflow import failed; nothing was published.",
          );
      if (
        !imported.credentials.some(
          (c) => c.id === signingId && c.type === "crypto",
        )
      )
        throw new Error("Test signing credential was not imported.");
      const copied = imported.workflows.find((w) => w.id === intakeId);
      if (
        JSON.stringify(JSON.parse(copied.staticData)) !==
        JSON.stringify(intake.staticData)
      )
        throw new Error(
          "The imported trigger checkpoint was not preserved; nothing was published.",
        );
      for (const id of [intakeId, recoveryId])
        docker("exec", container, "n8n", "publish:workflow", `--id=${id}`);
      const published = readN8n();
      for (const id of [intakeId, recoveryId])
        if (
          !published.workflows.some(
            (w) => w.id === id && w.active && w.activeVersionId,
          )
        )
          throw new Error("A test workflow did not publish.");
      for (const old of state.workflows) {
        const current = published.workflows.find((w) => w.id === old.id);
        for (const key of [
          "name",
          "active",
          "activeVersionId",
          "versionId",
          "nodes",
          "connections",
          "settings",
        ])
          if (current?.[key] !== old[key])
            throw new Error(
              `Existing workflow ${old.id} changed during installation; inspect before restarting.`,
            );
      }
      // Installed n8n 2.31.5's CLI requires a restart for publication to take effect.
      docker("restart", container);
      fs.writeFileSync(
        path.join(output, "connection-report.json"),
        JSON.stringify(
          {
            connectedAt: new Date().toISOString(),
            projectRef: target.ref,
            sourceId,
            workflowIds: [intakeId, recoveryId],
            existingWorkflowsPreserved: true,
            productionWrites: 0,
            testEmailDelivery: "mailpit",
          },
          null,
          2,
        ),
      );
      console.log(
        "Published the separate Supabase test intake and recovery workflows. Existing workflows and Google connections were preserved.",
      );
    } finally {
      try {
        docker(
          "exec",
          "--user",
          "0",
          container,
          "node",
          "-e",
          "const fs=require('node:fs'); for(const p of ['/tmp/supabase-test-signing.json','/tmp/supabase-test-intake-workflows.json'])fs.rmSync(p,{force:true});",
        );
      } finally {
        fs.rmSync(credentialPath, { force: true });
      }
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((error) => {
  console.error(
    error.name === "PostgresError"
      ? `Test intake connection failed (PostgreSQL ${error.code}).`
      : error.message.replace(
          /postgres(?:ql)?:\/\/[^\s]+/gu,
          "[redacted connection]",
        ),
  );
  process.exitCode = 1;
});
