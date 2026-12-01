import fs from "node:fs";
import { FORM_FIELD_ALIASES } from "../src/lib/domain/intake.ts";

export const developmentSourceId = "development-unified-form";
const origin = "http://app:3000";
const signing = {
  crypto: { id: "DevIntakeSigningV2", name: "LOCAL V2 Intake Signing" },
};
const notification = {
  httpHeaderAuth: {
    id: "DevNotificationAuthV2",
    name: "LOCAL V2 Notification Auth",
  },
};
const find = (workflow, name, type) => {
  const matches = workflow.nodes.filter(
    (node) => node.name === name && node.type === `n8n-nodes-base.${type}`,
  );
  if (matches.length !== 1) throw new Error(`Expected one ${name} node`);
  return matches[0];
};
function copyWorkflow(source, id, name) {
  return {
    id,
    name,
    active: false,
    nodes: source.nodes.map((node) => ({
      id: node.id,
      name: node.name,
      type: node.type,
      typeVersion: node.typeVersion,
      position: structuredClone(node.position),
      parameters: structuredClone(node.parameters),
    })),
    connections: structuredClone(source.connections),
    settings: {
      executionOrder: "v1",
      timezone: "Asia/Riyadh",
      saveDataSuccessExecution: "all",
      saveDataErrorExecution: "all",
      saveManualExecutions: true,
    },
    pinData: {},
  };
}

// Preserve the supplied graph, but do not execute exported Code or copy pinned
// applicants, polling state, production credentials, or the production sheet.
export function buildDevelopmentGmailWorkflows(
  sourceIntake,
  sourceEmail,
  emailTemplate,
) {
  const intake = copyWorkflow(
    sourceIntake,
    "DevUnifiedTriggerV2",
    "DEV - Unified Leave + Excuse - Google Sheets Intake",
  );
  const trigger = find(intake, "Google Sheets Trigger", "googleSheetsTrigger");
  trigger.parameters.documentId = {
    __rl: true,
    mode: "id",
    value: "SELECT_DEVELOPMENT_SPREADSHEET",
  };
  trigger.parameters.sheetName = {
    __rl: true,
    mode: "id",
    value: "SELECT_WORKSHEET_GID",
  };
  trigger.parameters.event = "rowAdded";
  trigger.notes =
    "Connect Google Sheets Trigger OAuth2 API and select a separate development form response sheet. Register it locally as development-unified-form in trigger mode. This workflow does not use physical row checkpoints.";
  const routing = find(intake, "Is Excuse Request?", "if");
  routing.parameters.conditions.conditions[0].leftValue =
    "={{ String($json['Type of Request نوع الطلب'] ?? $json['Type of Request'] ?? $json.requestKind ?? '') }}";

  const projection = `const aliases = ${JSON.stringify(FORM_FIELD_ALIASES)};
function documentValue(value) {
  const pending = Array.isArray(value) ? [...value] : [value];
  const links = [];
  while (pending.length) {
    const current = pending.shift();
    if (current === null || current === undefined) continue;
    if (Array.isArray(current)) { pending.push(...current); continue; }
    if (typeof current === 'object') {
      for (const key of ['url','href','link','value','webViewLink','files','file','items']) if (key in current) pending.push(current[key]);
      if (typeof current.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(current.id)) links.push('https://drive.google.com/open?id=' + encodeURIComponent(current.id));
      continue;
    }
    const raw = String(current).trim(); if (raw) links.push(raw);
  }
  return links.join(', ');
}
return $input.all().map((item, index) => {
  const entries = Object.entries(item.json); const fields = {};
  for (const [field, names] of Object.entries(aliases)) {
    for (const alias of [field, ...names]) {
      const matches = entries.filter(([header]) => { const key = header.trim().toLowerCase().replace(/\\s+/gu, ' '); const expected = alias.toLowerCase(); return key === expected || key.startsWith(expected + ' ') || key.startsWith(expected + ':') || key.includes('(' + expected + ')'); });
      const entry = matches.find(([, value]) => value !== null && String(value).trim() !== '') ?? matches[0];
      if (field === 'documentUrl' && entry && entry[1] !== null && entry[1] !== undefined) { fields[field] = documentValue(entry[1]); if (fields[field].trim()) break; }
      if (entry && ['string','number','boolean'].includes(typeof entry[1])) { fields[field] = String(entry[1]); if (fields[field].trim()) break; }
    }
  }
  return {json: {payload: {sourceId: ${JSON.stringify(developmentSourceId)}, fields}}, pairedItem: {item: index}};
});`;
  const prepare = fs.readFileSync(
    new URL("../n8n-local/code/prepare-signed-request.js", import.meta.url),
    "utf8",
  );
  for (const kind of ["Leave", "Excuse"]) {
    const normalize = find(intake, `Normalize & Validate ${kind}`, "code");
    normalize.parameters = { jsCode: projection };
    normalize.notes =
      "Preserves permitted original answers, including invalid answers. Validation now happens after durable receipt in the development app. No row number is invented; trigger receipt identity is derived by the app.";
    find(intake, `Prepare Signed ${kind} Request`, "code").parameters = {
      jsCode: prepare,
    };
    const hmac = find(intake, `HMAC ${kind} SHA-256`, "crypto");
    hmac.parameters = {
      action: "hmac",
      type: "SHA256",
      value: "={{ $json.signatureInput }}",
      dataPropertyName: "signatureHex",
      encoding: "hex",
      binaryData: false,
    };
    hmac.credentials = structuredClone(signing);
    const request = find(intake, `POST ${kind} Request`, "httpRequest");
    request.parameters.url = `${origin}/api/v1/integrations/n8n/intake/submissions`;
    request.retryOnFail = true;
    request.maxTries = 3;
    request.waitBetweenTries = 3000;
    request.notes =
      "Both branches save a durable submission before app validation. Retry failed transport executions with the same original answers; the Google Sheets Trigger does not provide the scheduled reader's row replay guarantee.";
  }
  if (intake.nodes.filter((n) => n.type === "n8n-nodes-base.code").length !== 4)
    throw new Error(
      "Unexpected exported intake Code nodes; review before adapting",
    );

  const email = copyWorkflow(
    sourceEmail,
    "DevGmailEmailV2",
    "DEV - Leave Approvals - Gmail Outbox Delivery",
  );
  for (const name of [
    "Notification Webhook",
    "Claim Email Jobs",
    "Acknowledge Delivery",
  ]) {
    const type = name === "Notification Webhook" ? "webhook" : "httpRequest";
    const target = find(email, name, type);
    // Use the reviewed parameters for this same claim/send/ack protocol.
    target.parameters = structuredClone(
      find(emailTemplate, name, type).parameters,
    );
    target.credentials = structuredClone(notification);
  }
  const webhook = find(email, "Notification Webhook", "webhook");
  webhook.webhookId = "dev-gmail-email-outbox-v2";
  webhook.parameters.path = "leave-approval-notifications";
  find(email, "Claim Email Jobs", "httpRequest").parameters.url =
    `${origin}/api/v1/integrations/n8n/notifications/claim`;
  find(email, "Acknowledge Delivery", "httpRequest").parameters.url =
    `={{ '${origin}/api/v1/integrations/n8n/notifications/' + $('Expand Claimed Jobs').item.json.id + '/ack' }}`;
  find(email, "Expand Claimed Jobs", "code").parameters = structuredClone(
    find(emailTemplate, "Expand Claimed Jobs", "code").parameters,
  );
  const gmail = find(email, "Send Approval Email", "gmail");
  gmail.parameters = structuredClone(
    find(emailTemplate, "Send Approval Email", "gmail").parameters,
  );
  gmail.retryOnFail = true;
  gmail.maxTries = 3;
  gmail.waitBetweenTries = 3000;
  gmail.notes =
    "Connect the Gmail account to use for development email. This sends real mail to the app's recipientEmail; use controlled test addresses in the development roster and staff accounts before publishing.";
  if (email.nodes.filter((n) => n.type === "n8n-nodes-base.code").length !== 1)
    throw new Error(
      "Unexpected exported email Code nodes; review before adapting",
    );
  const sweep = structuredClone(
    find(emailTemplate, "30-Minute Safety Sweep", "scheduleTrigger"),
  );
  sweep.position = [416, 100];
  email.nodes.push(sweep);
  email.connections[sweep.name] = {
    main: [[{ node: "Claim Email Jobs", type: "main", index: 0 }]],
  };
  return { intake, email };
}
