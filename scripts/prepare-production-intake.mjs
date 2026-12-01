import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");
const sourceId = "production-unified-form";
const nodeOf = (workflow, name, type) => {
  const matches = workflow.nodes?.filter(
    (node) => node.name === name && node.type === `n8n-nodes-base.${type}`,
  );
  if (matches?.length !== 1)
    throw new Error(`Expected one ${name} (${type}) node`);
  return matches[0];
};
function credential(node, type) {
  const value = node.credentials?.[type];
  if (typeof value?.id !== "string" || typeof value?.name !== "string")
    throw new Error(`Missing ${type} credential reference on ${node.name}`);
  // Only references, never credential data or arbitrary exported properties.
  return { id: value.id, name: value.name };
}
function originOf(node, expectedPath) {
  const url = new URL(node.parameters.url);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.pathname !== expectedPath ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(`Unexpected application endpoint on ${node.name}`);
  return url.origin;
}
function inactive(template, id, name) {
  return {
    id,
    name,
    active: false,
    nodes: structuredClone(template.nodes),
    connections: structuredClone(template.connections),
    settings: {
      executionOrder: "v1",
      timezone: "Asia/Riyadh",
      saveDataSuccessExecution: "none",
      saveDataErrorExecution: "none",
      saveManualExecutions: false,
    },
    pinData: {},
  };
}

// Production exports are data only. Graphs and executable code come exclusively
// from this repository's reviewed templates; pinned records are never copied.
export function buildProductionBundle(intakeExport, emailExport, templates) {
  const appOrigin = originOf(
    nodeOf(intakeExport, "POST Leave Request", "httpRequest"),
    "/api/v1/leave-requests",
  );
  const excuseOrigin = originOf(
    nodeOf(intakeExport, "POST Excuse Request", "httpRequest"),
    "/api/v1/excuse-requests",
  );
  const claimOrigin = originOf(
    nodeOf(emailExport, "Claim Email Jobs", "httpRequest"),
    "/api/v1/integrations/n8n/notifications/claim",
  );
  if (appOrigin !== excuseOrigin || appOrigin !== claimOrigin)
    throw new Error(
      "Exported intake and email workflows target different applications; reconcile before preparing a bundle.",
    );
  const signing = credential(
    nodeOf(intakeExport, "HMAC Leave SHA-256", "crypto"),
    "crypto",
  );
  const excuseSigning = credential(
    nodeOf(intakeExport, "HMAC Excuse SHA-256", "crypto"),
    "crypto",
  );
  if (signing.id !== excuseSigning.id)
    throw new Error(
      "Leave and excuse signing credentials differ; reconcile before preparing a bundle.",
    );
  const trigger = nodeOf(
    intakeExport,
    "Google Sheets Trigger",
    "googleSheetsTrigger",
  );
  const spreadsheetId = String(trigger.parameters.documentId?.value ?? "");
  const worksheetId = String(trigger.parameters.sheetName?.value ?? "");
  if (!/^[a-zA-Z0-9_-]+$/u.test(spreadsheetId) || !/^\d+$/u.test(worksheetId))
    throw new Error(
      "Expected an exported spreadsheet ID and numeric worksheet gid",
    );
  const intake = inactive(
    templates.intake,
    "V2ProdUnifiedIntake",
    "V2 Production - Durable Unified Intake",
  );
  const recovery = inactive(
    templates.recovery,
    "V2ProdRecovery",
    "V2 Production - Recover Saved Submissions",
  );
  for (const workflow of [intake, recovery]) {
    nodeOf(workflow, "Configuration", "code").parameters.jsCode =
      `return [{json: ${JSON.stringify({ appOrigin, sourceId: workflow === intake ? sourceId : "" })}}];`;
    for (const node of workflow.nodes.filter(
      (n) => n.type === "n8n-nodes-base.crypto",
    ))
      node.credentials = { crypto: { ...signing } };
  }
  const reader = nodeOf(intake, "Read response rows", "googleSheets");
  delete reader.credentials;
  reader.notes =
    "Select a Google Sheets OAuth2 API credential. The old Google Sheets Trigger OAuth2 API credential has a different type and is not assigned automatically. " +
    reader.notes;

  const email = inactive(
    templates.email,
    "V2ProdEmailOutbox",
    "V2 Production - Email Outbox with Safety Sweep",
  );
  for (const [name, type, auth] of [
    ["Notification Webhook", "webhook", "httpHeaderAuth"],
    ["Claim Email Jobs", "httpRequest", "httpHeaderAuth"],
    ["Acknowledge Delivery", "httpRequest", "httpHeaderAuth"],
    ["Send Approval Email", "gmail", "gmailOAuth2"],
  ])
    nodeOf(email, name, type).credentials = {
      [auth]: credential(nodeOf(emailExport, name, type), auth),
    };
  const webhookPath = nodeOf(emailExport, "Notification Webhook", "webhook")
    .parameters.path;
  if (
    typeof webhookPath !== "string" ||
    !/^[a-zA-Z0-9_/-]+$/u.test(webhookPath)
  )
    throw new Error("Unexpected notification webhook path");
  const webhook = nodeOf(email, "Notification Webhook", "webhook");
  webhook.parameters.path = webhookPath;
  webhook.webhookId = "90b32f3e-57b1-466a-af24-2f02b08c645b";
  const claim = nodeOf(email, "Claim Email Jobs", "httpRequest");
  claim.parameters.url = `${appOrigin}/api/v1/integrations/n8n/notifications/claim`;
  claim.notes =
    "Uses the exported production Header Auth reference. The V2 app renders approval and submission-issue messages through this same claim endpoint.";
  const ack = nodeOf(email, "Acknowledge Delivery", "httpRequest");
  ack.parameters.url = `={{ ${JSON.stringify(`${appOrigin}/api/v1/integrations/n8n/notifications/`)} + $('Expand Claimed Jobs').item.json.id + '/ack' }}`;
  ack.notes =
    "Uses the exported production Header Auth reference. Acknowledgement is idempotent for the active lease.";
  const workflows = {
    "durable-google-sheets.json": intake,
    "recover-submissions.json": recovery,
    "email-outbox.json": email,
  };
  if (
    Object.values(workflows).some((w) =>
      [intakeExport.id, emailExport.id].includes(w.id),
    )
  )
    throw new Error(
      "Prepared workflow ID conflicts with an exported production workflow",
    );
  return {
    workflows,
    source: {
      sourceId,
      name: "Unified production request form",
      spreadsheetId,
      worksheetId,
      sourceKind: "unified",
      headerRow: 1,
      firstNewRow: null,
      appOrigin,
      notificationWebhookPath: webhookPath,
      replacesWorkflowIds: { intake: intakeExport.id, email: emailExport.id },
    },
  };
}

function main() {
  const [intakePath, emailPath] = process.argv.slice(2);
  if (!intakePath || !emailPath || process.argv.length !== 4)
    throw new Error(
      'Usage: node scripts/prepare-production-intake.mjs "<production intake export.json>" "<production email export.json>"',
    );
  const read = (file) =>
    JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/u, ""));
  const bundle = buildProductionBundle(read(intakePath), read(emailPath), {
    intake: read(path.join(root, "n8n-local/v2/durable-google-sheets.json")),
    recovery: read(path.join(root, "n8n-local/v2/recover-submissions.json")),
    email: read(
      path.join(root, "n8n-local/workflows/approval-email-outbox.json"),
    ),
  });
  const output = path.join(root, ".local-development/production-v2");
  fs.mkdirSync(output, { recursive: true });
  for (const [file, value] of Object.entries({
    ...bundle.workflows,
    "source-config.json": bundle.source,
  }))
    fs.writeFileSync(
      path.join(output, file),
      JSON.stringify(value, null, 2) + "\n",
    );
  fs.writeFileSync(
    path.join(output, "README.md"),
    `# Prepared production V2 workflows

All three JSON workflows are inactive and have new workflow IDs. They have not been imported or run. Production endpoint, sheet identifiers and compatible credential references come from the supplied exports. No pinned applicant records or exported executable code are included.

1. Follow docs/v2-submission-intake.md for the app migration and controlled cutover. Copy only this reviewed bundle when ready; do not copy the surrounding local-development directory or development environment to the server.
2. Import durable-google-sheets.json and recover-submissions.json inactive. Check the app origin in Configuration and select the existing production Crypto credential if its reference does not resolve.
3. On Read response rows, connect/select **Google Sheets OAuth2 API**. The old trigger used **Google Sheets Trigger OAuth2 API**, a different credential type. Workflow exports do not include OAuth tokens or signing secrets. New n8n instances require credential setup.
4. Pause form acceptance, drain the old intake, disable it and record the first NEW physical sheet row. Confirm header row 1 in source-config.json. The first-new-row value is intentionally unset; historical responses must not be replayed automatically.
5. From the repository on the server, replace FIRST_NEW_ROW and run:

\`\`\`powershell
node --env-file=.env.server scripts/intake-source.mjs ${sourceId} "Unified production request form" ${bundle.source.spreadsheetId} ${bundle.source.worksheetId} unified FIRST_NEW_ROW 1
\`\`\`

6. The email-outbox.json file adds a 30-minute rescue schedule to the existing Gmail claim/send/ack flow. Check all four credential selections. Disable the old email worker before activating this replacement: both use the same webhook path. Keep the configured app notification webhook URL and secret consistent. No extra Gmail branch is required for submission errors.
7. Activate intake and recovery after the source is registered and the V2 app is ready. Resume forms and verify synthetic valid/invalid submissions, supervisor approval access and HR/director issue access, email delivery and correction. Avoid running old and new intake on the same rows.

The app origin preserved from the exports is ${bundle.source.appOrigin}. Verify reachability from the server n8n container; the exports do not establish the app's database location or deployment environment.
`,
  );
  console.log(
    "Prepared three inactive workflows and a cutover guide in .local-development/production-v2. No n8n or database changes made.",
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
)
  main();
