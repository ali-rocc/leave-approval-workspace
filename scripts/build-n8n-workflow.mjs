import fs from "node:fs";
import path from "node:path";

const projectRoot = path.resolve(import.meta.dirname, "..");
const normalizeCode = fs.readFileSync(
  path.join(projectRoot, "n8n-local", "code", "normalize-leave-request.js"),
  "utf8",
);
const normalizeExcuseCode = fs.readFileSync(
  path.join(projectRoot, "n8n-local", "code", "normalize-excuse-request.js"),
  "utf8",
);
const normalizeUnifiedCode = fs.readFileSync(
  path.join(projectRoot, "n8n-local", "code", "normalize-unified-request.js"),
  "utf8",
);
const prepareCode = fs.readFileSync(
  path.join(projectRoot, "n8n-local", "code", "prepare-signed-request.js"),
  "utf8",
);

const workflow = {
  id: "LveSheetIntake01",
  name: "Leave Requests - Google Sheets Intake",
  nodes: [
    {
      parameters: {
        pollTimes: {
          item: [{ mode: "everyMinute" }],
        },
        documentId: {
          __rl: true,
          value: "REPLACE_WITH_SPREADSHEET_ID",
          mode: "id",
        },
        sheetName: {
          __rl: true,
          value: "Form Responses 1",
          mode: "name",
        },
        event: "rowAdded",
        options: {},
      },
      id: "815cc1d8-0f7d-44fb-8b54-3a93cf8ca101",
      name: "Google Sheets Trigger",
      type: "n8n-nodes-base.googleSheetsTrigger",
      typeVersion: 1,
      position: [0, 0],
      notes:
        "Select your existing Google Sheets credential, spreadsheet, and response sheet after import.",
    },
    {
      parameters: { jsCode: normalizeCode },
      id: "815cc1d8-0f7d-44fb-8b54-3a93cf8ca102",
      name: "Normalize & Validate",
      type: "n8n-nodes-base.code",
      typeVersion: 2,
      position: [300, 0],
      notes:
        "Maps current bilingual or recommended English headers, removes National/Iqama ID, validates dates, and generates a stable external request ID.",
    },
    {
      parameters: { jsCode: prepareCode },
      id: "815cc1d8-0f7d-44fb-8b54-3a93cf8ca103",
      name: "Prepare Signed Request",
      type: "n8n-nodes-base.code",
      typeVersion: 2,
      position: [600, 0],
      notes:
        "Creates the exact JSON body and timestamp without importing any Node modules.",
    },
    {
      parameters: {
        action: "hmac",
        type: "SHA256",
        value: "={{ $json.signatureInput }}",
        dataPropertyName: "signatureHex",
        encoding: "hex",
        binaryData: false,
      },
      id: "815cc1d8-0f7d-44fb-8b54-3a93cf8ca106",
      name: "HMAC SHA-256",
      type: "n8n-nodes-base.crypto",
      typeVersion: 2,
      position: [900, 0],
      notes:
        "Select an n8n Crypto credential whose HMAC Secret matches the application's N8N_INGESTION_SECRET. No environment-variable access is needed.",
    },
    {
      parameters: {
        method: "POST",
        url: "https://leave-workspace.example.com/api/v1/leave-requests",
        sendHeaders: true,
        headerParameters: {
          parameters: [
            { name: "Content-Type", value: "application/json" },
            {
              name: "X-Leave-Timestamp",
              value: "={{ $json.signatureTimestamp }}",
            },
            {
              name: "X-Leave-Signature",
              value: "={{ 'sha256=' + $json.signatureHex }}",
            },
          ],
        },
        sendBody: true,
        contentType: "raw",
        rawContentType: "application/json",
        body: "={{ $json.body }}",
        options: {
          response: {
            response: {
              responseFormat: "json",
            },
          },
        },
      },
      id: "815cc1d8-0f7d-44fb-8b54-3a93cf8ca104",
      name: "POST Leave Request",
      type: "n8n-nodes-base.httpRequest",
      typeVersion: 4.2,
      position: [1200, 0],
      retryOnFail: true,
      maxTries: 3,
      waitBetweenTries: 3000,
      notes:
        "Retries are safe because the application enforces idempotency. Non-2xx responses fail the execution and retain the API error.",
    },
    {
      parameters: {},
      id: "815cc1d8-0f7d-44fb-8b54-3a93cf8ca105",
      name: "Stored or Replay Confirmed",
      type: "n8n-nodes-base.noOp",
      typeVersion: 1,
      position: [1500, 0],
      notes:
        "Reached only after the API accepts a new request or confirms an idempotent replay.",
    },
  ],
  pinData: {},
  connections: {
    "Google Sheets Trigger": {
      main: [[{ node: "Normalize & Validate", type: "main", index: 0 }]],
    },
    "Normalize & Validate": {
      main: [[{ node: "Prepare Signed Request", type: "main", index: 0 }]],
    },
    "Prepare Signed Request": {
      main: [[{ node: "HMAC SHA-256", type: "main", index: 0 }]],
    },
    "HMAC SHA-256": {
      main: [[{ node: "POST Leave Request", type: "main", index: 0 }]],
    },
    "POST Leave Request": {
      main: [[{ node: "Stored or Replay Confirmed", type: "main", index: 0 }]],
    },
  },
  active: false,
  settings: {
    executionOrder: "v1",
    timezone: "Asia/Riyadh",
    saveDataErrorExecution: "none",
    saveDataSuccessExecution: "none",
  },
  versionId: "815cc1d8-0f7d-44fb-8b54-3a93cf8ca199",
  meta: {
    templateCredsSetupCompleted: false,
  },
  tags: [],
};

const excuseWorkflow = {
  id: "ExcSheetIntake01",
  name: "Excuse Requests - Google Sheets Intake",
  nodes: [
    {
      parameters: {
        pollTimes: {
          item: [{ mode: "everyMinute" }],
        },
        documentId: {
          __rl: true,
          value: "REPLACE_WITH_EXCUSE_SPREADSHEET_ID",
          mode: "id",
        },
        sheetName: {
          __rl: true,
          value: "Form Responses 1",
          mode: "name",
        },
        event: "rowAdded",
        options: {},
      },
      id: "915cc1d8-0f7d-44fb-8b54-3a93cf8ca101",
      name: "Google Sheets Trigger",
      type: "n8n-nodes-base.googleSheetsTrigger",
      typeVersion: 1,
      position: [0, 0],
      notes:
        "Select the Google credential and response sheet linked to the Excuse Request Form.",
    },
    {
      parameters: { jsCode: normalizeExcuseCode },
      id: "915cc1d8-0f7d-44fb-8b54-3a93cf8ca102",
      name: "Normalize & Validate Excuse",
      type: "n8n-nodes-base.code",
      typeVersion: 2,
      position: [300, 0],
      notes:
        "Maps the excuse-form headers and job title for department-manager routing, validates the duration against Time Out/Time In, and generates a stable external request ID.",
    },
    {
      parameters: { jsCode: prepareCode },
      id: "915cc1d8-0f7d-44fb-8b54-3a93cf8ca103",
      name: "Prepare Signed Request",
      type: "n8n-nodes-base.code",
      typeVersion: 2,
      position: [600, 0],
      notes:
        "Creates the exact JSON body and timestamp without importing any Node modules.",
    },
    {
      parameters: {
        action: "hmac",
        type: "SHA256",
        value: "={{ $json.signatureInput }}",
        dataPropertyName: "signatureHex",
        encoding: "hex",
        binaryData: false,
      },
      id: "915cc1d8-0f7d-44fb-8b54-3a93cf8ca106",
      name: "HMAC SHA-256",
      type: "n8n-nodes-base.crypto",
      typeVersion: 2,
      position: [900, 0],
      notes:
        "Select the existing n8n Crypto credential whose HMAC Secret matches N8N_INGESTION_SECRET.",
    },
    {
      parameters: {
        method: "POST",
        url: "https://leave-workspace.example.com/api/v1/excuse-requests",
        sendHeaders: true,
        headerParameters: {
          parameters: [
            { name: "Content-Type", value: "application/json" },
            {
              name: "X-Leave-Timestamp",
              value: "={{ $json.signatureTimestamp }}",
            },
            {
              name: "X-Leave-Signature",
              value: "={{ 'sha256=' + $json.signatureHex }}",
            },
          ],
        },
        sendBody: true,
        contentType: "raw",
        rawContentType: "application/json",
        body: "={{ $json.body }}",
        options: {
          response: {
            response: {
              responseFormat: "json",
            },
          },
        },
      },
      id: "915cc1d8-0f7d-44fb-8b54-3a93cf8ca104",
      name: "POST Excuse Request",
      type: "n8n-nodes-base.httpRequest",
      typeVersion: 4.2,
      position: [1200, 0],
      retryOnFail: true,
      maxTries: 3,
      waitBetweenTries: 3000,
      notes:
        "Retries are safe because the application enforces idempotency. Replace the example origin with the deployed APP_BASE_URL.",
    },
    {
      parameters: {},
      id: "915cc1d8-0f7d-44fb-8b54-3a93cf8ca105",
      name: "Stored or Replay Confirmed",
      type: "n8n-nodes-base.noOp",
      typeVersion: 1,
      position: [1500, 0],
      notes:
        "Reached only after the API accepts a new excuse or confirms an idempotent replay.",
    },
  ],
  pinData: {},
  connections: {
    "Google Sheets Trigger": {
      main: [[{ node: "Normalize & Validate Excuse", type: "main", index: 0 }]],
    },
    "Normalize & Validate Excuse": {
      main: [[{ node: "Prepare Signed Request", type: "main", index: 0 }]],
    },
    "Prepare Signed Request": {
      main: [[{ node: "HMAC SHA-256", type: "main", index: 0 }]],
    },
    "HMAC SHA-256": {
      main: [[{ node: "POST Excuse Request", type: "main", index: 0 }]],
    },
    "POST Excuse Request": {
      main: [[{ node: "Stored or Replay Confirmed", type: "main", index: 0 }]],
    },
  },
  active: false,
  settings: {
    executionOrder: "v1",
    timezone: "Asia/Riyadh",
    saveDataErrorExecution: "none",
    saveDataSuccessExecution: "none",
  },
  versionId: "915cc1d8-0f7d-44fb-8b54-3a93cf8ca199",
  meta: {
    templateCredsSetupCompleted: false,
  },
  tags: [],
};

const notificationWorkflow = {
  id: "LveApprovalEmail01",
  name: "Leave Approvals - Email Outbox Delivery",
  nodes: [
    {
      parameters: {
        httpMethod: "POST",
        path: "leave-approval-notifications",
        authentication: "headerAuth",
        responseMode: "onReceived",
        options: {},
      },
      id: "815cc1d8-0f7d-44fb-8b54-3a93cf8cb201",
      name: "Notification Webhook",
      type: "n8n-nodes-base.webhook",
      typeVersion: 2.1,
      position: [0, 0],
      webhookId: "815cc1d8-0f7d-44fb-8b54-3a93cf8cb201",
      notes:
        "Receives an authenticated POST from the application after notification jobs are committed. Use path leave-approval-notifications, response mode Immediately, and the same scoped Header Auth credential used by the claim and acknowledgement nodes.",
    },
    {
      parameters: {
        rule: {
          interval: [{ field: "minutes", minutesInterval: 30 }],
        },
      },
      id: "815cc1d8-0f7d-44fb-8b54-3a93cf8cb206",
      name: "30-Minute Safety Sweep",
      type: "n8n-nodes-base.scheduleTrigger",
      typeVersion: 1.2,
      position: [0, 180],
      notes:
        "Runs the Riyadh birthday check and rescues durable jobs stranded by a transient webhook or delivery failure. Normal request and account delivery still starts immediately from the authenticated webhook; this sweep runs every 30 minutes, not every minute.",
    },
    {
      parameters: {
        method: "POST",
        url: "https://leave-workspace.example.com/api/v1/integrations/n8n/notifications/claim",
        authentication: "genericCredentialType",
        genericAuthType: "httpHeaderAuth",
        sendHeaders: true,
        headerParameters: {
          parameters: [{ name: "Content-Type", value: "application/json" }],
        },
        sendBody: true,
        contentType: "raw",
        rawContentType: "application/json",
        body: JSON.stringify({
          leaseSeconds: 300,
          limit: 25,
          workerId: "n8n-email-delivery",
        }),
        options: {},
      },
      id: "815cc1d8-0f7d-44fb-8b54-3a93cf8cb202",
      name: "Claim Email Jobs",
      type: "n8n-nodes-base.httpRequest",
      typeVersion: 4.2,
      position: [300, 0],
      retryOnFail: true,
      maxTries: 3,
      waitBetweenTries: 3000,
      notes:
        "Select an HTTP Header Auth credential with name Authorization and value Bearer <N8N_NOTIFICATION_SECRET>. Replace the example app URL.",
    },
    {
      parameters: {
        jsCode:
          'const jobs = $input.first().json?.data?.jobs;\nif (!Array.isArray(jobs)) throw new Error("Claim response did not contain data.jobs.");\nreturn jobs.map((job) => ({ json: job }));\n',
      },
      id: "815cc1d8-0f7d-44fb-8b54-3a93cf8cb203",
      name: "Expand Claimed Jobs",
      type: "n8n-nodes-base.code",
      typeVersion: 2,
      position: [600, 0],
      notes:
        "Produces one item per email. Zero claimed jobs produces zero items and sends nothing.",
    },
    {
      parameters: {
        resource: "message",
        operation: "send",
        sendTo: "={{ $json.recipientEmail }}",
        subject: "={{ $json.subject }}",
        emailType: "html",
        message: "={{ $json.html }}",
        options: { appendAttribution: false },
      },
      id: "815cc1d8-0f7d-44fb-8b54-3a93cf8cb204",
      name: "Send Approval Email",
      type: "n8n-nodes-base.gmail",
      typeVersion: 2.1,
      position: [900, 0],
      retryOnFail: true,
      maxTries: 3,
      waitBetweenTries: 3000,
      notes:
        "Select the Google Workspace/Gmail credential used to send account and approval messages. Transient failures retry up to three times. This workflow stores neither successful nor failed execution payloads because confirmation links are sensitive.",
    },
    {
      parameters: {
        method: "POST",
        url: "={{ 'https://leave-workspace.example.com/api/v1/integrations/n8n/notifications/' + $('Expand Claimed Jobs').item.json.id + '/ack' }}",
        authentication: "genericCredentialType",
        genericAuthType: "httpHeaderAuth",
        sendHeaders: true,
        headerParameters: {
          parameters: [{ name: "Content-Type", value: "application/json" }],
        },
        sendBody: true,
        contentType: "raw",
        rawContentType: "application/json",
        body: "={{ JSON.stringify({ leaseToken: $('Expand Claimed Jobs').item.json.leaseToken, providerMessageId: String($json.id || $json.threadId || '') }) }}",
        options: {},
      },
      id: "815cc1d8-0f7d-44fb-8b54-3a93cf8cb205",
      name: "Acknowledge Delivery",
      type: "n8n-nodes-base.httpRequest",
      typeVersion: 4.2,
      position: [1200, 0],
      retryOnFail: true,
      maxTries: 3,
      waitBetweenTries: 3000,
      notes:
        "Uses the same scoped Header Auth credential. For local Docker testing, replace the entire URL field with: ={{ 'http://host.docker.internal:3000/api/v1/integrations/n8n/notifications/' + $('Expand Claimed Jobs').item.json.id + '/ack' }}. Acknowledgement is idempotent for the active lease.",
    },
  ],
  pinData: {},
  connections: {
    "Notification Webhook": {
      main: [[{ node: "Claim Email Jobs", type: "main", index: 0 }]],
    },
    "30-Minute Safety Sweep": {
      main: [[{ node: "Claim Email Jobs", type: "main", index: 0 }]],
    },
    "Claim Email Jobs": {
      main: [[{ node: "Expand Claimed Jobs", type: "main", index: 0 }]],
    },
    "Expand Claimed Jobs": {
      main: [[{ node: "Send Approval Email", type: "main", index: 0 }]],
    },
    "Send Approval Email": {
      main: [[{ node: "Acknowledge Delivery", type: "main", index: 0 }]],
    },
  },
  active: false,
  settings: {
    executionOrder: "v1",
    timezone: "Asia/Riyadh",
    saveDataErrorExecution: "none",
    saveDataSuccessExecution: "none",
  },
  versionId: "815cc1d8-0f7d-44fb-8b54-3a93cf8cb299",
  meta: { templateCredsSetupCompleted: false },
  tags: [],
};

const outputPath = path.join(
  projectRoot,
  "n8n-local",
  "workflows",
  "leave-requests-google-sheets.json",
);
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${JSON.stringify(workflow, null, 2)}\n`, "utf8");
console.log(`Generated ${outputPath}`);

const excuseOutputPath = path.join(
  projectRoot,
  "n8n-local",
  "workflows",
  "excuse-requests-google-sheets.json",
);
fs.writeFileSync(
  excuseOutputPath,
  `${JSON.stringify(excuseWorkflow, null, 2)}\n`,
  "utf8",
);
console.log(`Generated ${excuseOutputPath}`);

const notificationOutputPath = path.join(
  projectRoot,
  "n8n-local",
  "workflows",
  "approval-email-outbox.json",
);
fs.writeFileSync(
  notificationOutputPath,
  `${JSON.stringify(notificationWorkflow, null, 2)}\n`,
  "utf8",
);
console.log(`Generated ${notificationOutputPath}`);

const unifiedOutputPath = path.join(
  projectRoot,
  "n8n-local",
  "workflows",
  "requests-google-sheets.json",
);
const unifiedWorkflow = JSON.parse(fs.readFileSync(unifiedOutputPath, "utf8"));
const unifiedNormalizeNode = unifiedWorkflow.nodes.find(
  (node) => node.name === "Normalize & Route Request",
);
if (!unifiedNormalizeNode) {
  throw new Error(
    "Normalize & Route Request node is missing from the unified workflow.",
  );
}
unifiedNormalizeNode.parameters.jsCode = normalizeUnifiedCode;
const unifiedPostNode = unifiedWorkflow.nodes.find(
  (node) => node.name === "POST Request",
);
if (!unifiedPostNode) {
  throw new Error("POST Request node is missing from the unified workflow.");
}
unifiedPostNode.parameters.options = {
  response: { response: { responseFormat: "json" } },
};
fs.writeFileSync(
  unifiedOutputPath,
  `${JSON.stringify(unifiedWorkflow, null, 2)}\n`,
  "utf8",
);
console.log(`Generated ${unifiedOutputPath}`);
