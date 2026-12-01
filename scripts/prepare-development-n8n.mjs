import fs from "node:fs";
import path from "node:path";
import { buildDevelopmentGmailWorkflows } from "./development-gmail-workflows.mjs";

const useMailpit = process.argv.includes("--mailpit");
const target = ".local-development/n8n";
fs.mkdirSync(target, { recursive: true });
for (const name of ["N8N_INGESTION_SECRET", "N8N_NOTIFICATION_SECRET"])
  if (!process.env[name]) throw new Error("Use --env-file=.env.development");
const credentials = [
  {
    id: "DevIntakeSigningV2",
    name: "LOCAL V2 Intake Signing",
    type: "crypto",
    data: { hmacSecret: process.env.N8N_INGESTION_SECRET },
  },
  {
    id: "DevNotificationAuthV2",
    name: "LOCAL V2 Notification Auth",
    type: "httpHeaderAuth",
    data: {
      name: "Authorization",
      value: `Bearer ${process.env.N8N_NOTIFICATION_SECRET}`,
    },
  },
  {
    id: "DevMailpitV2",
    name: "LOCAL Mailpit (captured email)",
    type: "smtp",
    data: {
      user: "",
      password: "",
      host: "mailpit",
      port: 1025,
      secure: false,
      disableStartTls: true,
      hostName: "",
    },
  },
];
const ref = (type) => {
  const c = credentials.find((value) => value.type === type);
  return { [type]: { id: c.id, name: c.name } };
};
const load = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const recovery = load("n8n-local/v2/recover-submissions.json");
let intake = load("n8n-local/v2/durable-google-sheets.json");
for (const workflow of [recovery, intake])
  for (const node of workflow.nodes)
    if (node.type === "n8n-nodes-base.crypto") node.credentials = ref("crypto");
let email = load("n8n-local/workflows/approval-email-outbox.json");
email.id = "DevCapturedEmailV2";
email.name = "LOCAL - Captured Email Delivery";
for (const node of email.nodes) {
  if (node.parameters.url)
    node.parameters.url = node.parameters.url.replaceAll(
      "https://leave-workspace.example.com",
      "http://app:3000",
    );
  if (
    node.type === "n8n-nodes-base.httpRequest" ||
    node.type === "n8n-nodes-base.webhook"
  )
    node.credentials = ref("httpHeaderAuth");
  if (node.type === "n8n-nodes-base.gmail") {
    node.type = "n8n-nodes-base.emailSend";
    node.typeVersion = 2.1;
    node.credentials = ref("smtp");
    node.parameters = {
      fromEmail: "leave-calendar@local.test",
      toEmail: "={{ $json.recipientEmail }}",
      subject: "={{ $json.subject }}",
      emailFormat: "both",
      html: "={{ $json.html }}",
      text: "={{ $json.text }}",
      options: { appendAttribution: false },
    };
  }
  if (node.type === "n8n-nodes-base.scheduleTrigger")
    node.parameters.rule.interval[0].minutesInterval = 1;
}
delete email.versionId;
if (!useMailpit) {
  ({ intake, email } = buildDevelopmentGmailWorkflows(
    load(
      "n8n-local/workflows/Unified Leave + Excuse - Google Sheets Intake (IF Routing).json",
    ),
    load("n8n-local/workflows/Leave Approvals - Email Outbox Delivery.json"),
    load("n8n-local/workflows/approval-email-outbox.json"),
  ));
}
for (const workflow of [recovery, intake, email])
  workflow.settings = {
    ...workflow.settings,
    saveDataSuccessExecution: "all",
    saveDataErrorExecution: "all",
    saveManualExecutions: true,
  };
const fixture = structuredClone(recovery);
fixture.id = "DevFixtureIntakeV2";
fixture.name = "LOCAL - Synthetic Intake Test";
fixture.nodes[0] = {
  id: "LocalTestWebhook",
  name: "Local test webhook",
  type: "n8n-nodes-base.webhook",
  typeVersion: 2.1,
  position: [0, 0],
  webhookId: "local-v2-intake-test",
  parameters: {
    httpMethod: "POST",
    path: "local-v2-intake-test",
    authentication: "headerAuth",
    responseMode: "lastNode",
    options: {},
  },
  credentials: ref("httpHeaderAuth"),
};
fixture.connections["Local test webhook"] = fixture.connections["Every minute"];
delete fixture.connections["Every minute"];
fixture.nodes.find((n) => n.name === "Prepare recovery").parameters.jsCode =
  `const input = $('Local test webhook').first().json.body; const body = JSON.stringify({sourceId: 'local-fixtures', rowNumber: input.rowNumber, fields: input.fields}); const timestamp = new Date().toISOString(); return [{json: {body, timestamp, signatureInput: timestamp + '.' + body}}];`;
fixture.nodes.find(
  (n) => n.name === "Process saved submissions",
).parameters.url = "http://app:3000/api/v1/integrations/n8n/intake/submissions";
fs.writeFileSync(
  path.join(target, "credentials.json"),
  JSON.stringify(
    useMailpit ? credentials : credentials.filter((c) => c.type !== "smtp"),
    null,
    2,
  ),
);
fs.writeFileSync(
  path.join(target, "workflows.json"),
  JSON.stringify([recovery, intake, email, fixture], null, 2),
);
for (const [file, workflow] of Object.entries({
  "unified-google-sheets.json": intake,
  "email-outbox.json": email,
  "recover-submissions.json": recovery,
}))
  fs.writeFileSync(
    path.join(target, file),
    JSON.stringify(workflow, null, 2) + "\n",
  );
console.log(
  `Prepared local ${useMailpit ? "Mailpit test" : "Google Sheets Trigger + Gmail"} workflows in .local-development/n8n. Google credentials must be connected in the development n8n editor.`,
);
