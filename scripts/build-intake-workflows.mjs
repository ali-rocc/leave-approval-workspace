import fs from "node:fs";
import path from "node:path";
import { FORM_FIELD_ALIASES } from "../src/lib/domain/intake.ts";

const root = path.resolve(import.meta.dirname, "..");
const directory = path.join(root, "n8n-local", "v2");
fs.mkdirSync(directory, { recursive: true });
const node = (name, type, parameters, x, extra = {}) => ({
  id: name.replace(/\W/g, ""),
  name,
  type: `n8n-nodes-base.${type}`,
  typeVersion:
    type === "httpRequest" ? 4.2 : type === "scheduleTrigger" ? 1.2 : 2,
  position: [x, 0],
  parameters,
  ...extra,
});
const schedule = () =>
  node(
    "Every minute",
    "scheduleTrigger",
    { rule: { interval: [{ field: "minutes", minutesInterval: 1 }] } },
    0,
  );
const config = (sourceId) =>
  node(
    "Configuration",
    "code",
    {
      jsCode: `return [{json: {appOrigin: "http://app:3000", sourceId: ${JSON.stringify(sourceId)}}}];`,
    },
    200,
  );
const prepare = (name, expression, x) =>
  node(
    name,
    "code",
    {
      jsCode: `return $input.all().map((item, index) => { const body = JSON.stringify(${expression}); const timestamp = new Date().toISOString(); return {json: {body, timestamp, signatureInput: timestamp + "." + body}, pairedItem: {item: index}}; });`,
    },
    x,
  );
const sign = (name, x) =>
  node(
    name,
    "crypto",
    {
      action: "hmac",
      type: "SHA256",
      value: "={{ $json.signatureInput }}",
      dataPropertyName: "signatureHex",
      encoding: "hex",
      binaryData: false,
    },
    x,
    {
      notes:
        "Select a Crypto credential whose HMAC Secret matches N8N_INGESTION_SECRET.",
    },
  );
const post = (name, operation, x, continueOnError = false) =>
  node(
    name,
    "httpRequest",
    {
      method: "POST",
      url: `={{ $('Configuration').first().json.appOrigin + '/api/v1/integrations/n8n/intake/${operation}' }}`,
      sendHeaders: true,
      headerParameters: {
        parameters: [
          { name: "Content-Type", value: "application/json" },
          { name: "X-Leave-Timestamp", value: "={{ $json.timestamp }}" },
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
      options: { timeout: 30000 },
    },
    x,
    continueOnError
      ? {
          onError: "continueRegularOutput",
          notes:
            "A transport failure does not advance the database checkpoint. The next scheduled poll replays this row; other items can still be received.",
        }
      : {},
  );
function workflow(id, name, nodes) {
  const connections = {};
  for (let i = 0; i < nodes.length - 1; i++)
    connections[nodes[i].name] = {
      main: [[{ node: nodes[i + 1].name, type: "main", index: 0 }]],
    };
  return {
    id,
    name,
    active: false,
    nodes,
    connections,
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

// Only these form columns leave the Sheets node. The API applies the same allowlist again.
const projection = `const aliases = ${JSON.stringify(FORM_FIELD_ALIASES)};
function documentValue(value) {
  const pending = Array.isArray(value) ? [...value] : [value];
  const links = [];
  while (pending.length) {
    const current = pending.shift();
    if (current === null || current === undefined) continue;
    if (Array.isArray(current)) { pending.push(...current); continue; }
    if (typeof current === 'object') { for (const key of ['url','href','link','value','webViewLink']) if (key in current) pending.push(current[key]); continue; }
    const raw = String(current).trim(); if (raw) links.push(raw);
  }
  return links.join(', ');
}
const source = $('Checkpoint').first().json.data;
return $input.all().map((item, index) => {
  const rowNumber = Number(item.json.row_number);
  if (!Number.isInteger(rowNumber) || rowNumber < source.nextRow) throw new Error('Missing or invalid Google Sheets row_number. Do not derive row identity from item order.');
  const entries = Object.entries(item.json); const fields = {};
  for (const [field, names] of Object.entries(aliases)) {
    for (const alias of [field, ...names]) {
      const matches = entries.filter(([header]) => {const key = header.trim().toLowerCase().replace(/\\s+/gu, ' '); const expected = alias.toLowerCase(); return key === expected || key.startsWith(expected + ' ') || key.startsWith(expected + ':') || key.includes('(' + expected + ')'); });
      const entry = matches.find(([,value]) => value !== null && String(value).trim() !== '') ?? matches[0];
      if (field === 'documentUrl' && entry && entry[1] !== null && entry[1] !== undefined) { fields[field] = documentValue(entry[1]); if (fields[field].trim()) break; }
      if (entry && ['string','number','boolean'].includes(typeof entry[1])) { fields[field] = String(entry[1]); if (fields[field].trim()) break; }
    }
  }
  return {json: {sourceId: source.sourceId, rowNumber, fields}, pairedItem: {item: index}};
});`;

const intake = workflow(
  "DurableSheetIntakeV2",
  "V2 - Durable Google Sheets Intake",
  [
    schedule(),
    config("REPLACE_WITH_REGISTERED_SOURCE_ID"),
    prepare("Prepare checkpoint", "{sourceId: item.json.sourceId}", 400),
    sign("Sign checkpoint", 600),
    post("Checkpoint", "checkpoint", 800),
    node(
      "Read response rows",
      "googleSheets",
      {
        resource: "sheet",
        operation: "read",
        documentId: {
          __rl: true,
          value: "={{ $json.data.spreadsheetId }}",
          mode: "id",
        },
        sheetName: {
          __rl: true,
          value: "={{ $json.data.worksheetId }}",
          mode: "id",
        },
        options: {
          dataLocationOnSheet: {
            values: {
              rangeDefinition: "specifyRange",
              headerRow: "={{ $json.data.headerRow }}",
              firstDataRow: "={{ $json.data.nextRow }}",
            },
          },
          outputFormatting: {
            values: { general: "FORMATTED_VALUE", date: "FORMATTED_STRING" },
          },
          returnFirstMatch: false,
        },
      },
      1000,
      {
        typeVersion: 4.7,
        notes:
          "Select Google Sheets OAuth credentials. Keep the original response sheet append-only, with unique headers and no inserted, deleted, reordered, or blank rows. Dates: M/D/YYYY, timezone Riyadh. Source and cutover are configured in the application database.",
      },
    ),
    node("Keep permitted fields", "code", { jsCode: projection }, 1200),
    prepare("Prepare receipt", "item.json", 1400),
    sign("Sign receipt", 1600),
    post("Save submission", "submissions", 1800, true),
  ],
);
const recovery = workflow(
  "DurableRecoveryV2",
  "V2 - Recover Saved Submissions",
  [
    schedule(),
    config(""),
    prepare("Prepare recovery", "{limit: 25}", 400),
    sign("Sign recovery", 600),
    post("Process saved submissions", "process", 800),
  ],
);
for (const [name, value] of [
  ["durable-google-sheets.json", intake],
  ["recover-submissions.json", recovery],
])
  fs.writeFileSync(
    path.join(directory, name),
    JSON.stringify(value, null, 2) + "\n",
  );
console.log("Generated inactive V2 intake and recovery templates.");
