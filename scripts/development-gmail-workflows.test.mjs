import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { buildDevelopmentGmailWorkflows } from "./development-gmail-workflows.mjs";
import { projectFormValues } from "../src/lib/domain/intake.ts";

const template = JSON.parse(
  fs.readFileSync("n8n-local/workflows/approval-email-outbox.json", "utf8"),
);
const layout = JSON.parse(
  fs.readFileSync(
    "n8n-local/fixtures/unified-production-layout.sample.json",
    "utf8",
  ),
);
const node = (name, type, parameters = {}) => ({
  id: name,
  name,
  type: `n8n-nodes-base.${type}`,
  typeVersion: 2,
  position: [100, 200],
  parameters,
  credentials: { arbitrary: { id: "PRODUCTION-CREDENTIAL" } },
});
function fixtures() {
  const intake = {
    id: "production-intake",
    active: true,
    pinData: { trigger: [{ json: { private: "PINNED-APPLICANT" } }] },
    staticData: { lastRow: 200 },
    nodes: [
      node("Google Sheets Trigger", "googleSheetsTrigger", {
        documentId: { value: "PRODUCTION-SHEET" },
        sheetName: { value: 123 },
      }),
      node("Is Excuse Request?", "if", {
        conditions: { conditions: [{ leftValue: "old" }] },
      }),
      ...["Leave", "Excuse"].flatMap((kind) => [
        node(`Normalize & Validate ${kind}`, "code", {
          jsCode: "EXPORTED-CODE",
        }),
        node(`Prepare Signed ${kind} Request`, "code", {
          jsCode: "EXPORTED-CODE",
        }),
        node(`HMAC ${kind} SHA-256`, "crypto"),
        node(`POST ${kind} Request`, "httpRequest", {
          url: "https://production.example/api",
        }),
      ]),
    ],
    connections: {
      "Is Excuse Request?": {
        main: [
          [{ node: "Normalize & Validate Excuse", type: "main", index: 0 }],
          [{ node: "Normalize & Validate Leave", type: "main", index: 0 }],
        ],
      },
    },
  };
  const email = structuredClone(template);
  email.nodes = email.nodes.filter((n) => n.name !== "30-Minute Safety Sweep");
  delete email.connections["30-Minute Safety Sweep"];
  email.nodes.find((n) => n.type === "n8n-nodes-base.code").parameters.jsCode =
    "EXPORTED-CODE";
  return { intake, email };
}
describe("development adaptation of the supplied production workflows", () => {
  it("keeps both branches while saving invalid answers without leaking unrelated columns", () => {
    const source = fixtures();
    const result = buildDevelopmentGmailWorkflows(
      source.intake,
      source.email,
      template,
    );
    expect(result.intake.connections).toEqual(source.intake.connections);
    const rows = [
      layout.leave,
      {
        ...layout.excuse,
        "Upload your Documents رفع المستندات المطلوبة": [
          {
            id: "synthetic-excuse-file-id",
            name: "supporting-document.pdf",
            mimeType: "application/pdf",
          },
        ],
      },
      {
        "Employee Email": "invalid",
        "National/Iqama ID": "PRIVATE-ID",
        Timestamp: "bad timestamp",
      },
    ];
    for (const kind of ["Leave", "Excuse"]) {
      const code = result.intake.nodes.find(
        (n) => n.name === `Normalize & Validate ${kind}`,
      ).parameters.jsCode;
      const output = new Function("$input", code)({
        all: () => rows.map((json) => ({ json })),
      });
      expect(output.map((item) => item.json.payload)).toEqual(
        rows.map((row) => ({
          sourceId: "development-unified-form",
          fields: projectFormValues(row),
        })),
      );
      expect(JSON.stringify(output)).not.toContain("PRIVATE-ID");
      const prepare = result.intake.nodes.find(
        (n) => n.name === `Prepare Signed ${kind} Request`,
      ).parameters.jsCode;
      const signed = new Function("$input", prepare)({ all: () => output });
      expect(JSON.parse(signed[2].json.body).fields.employeeEmail).toBe(
        "invalid",
      );
      expect(signed[2].json.signatureInput).toBe(
        signed[2].json.signatureTimestamp + "." + signed[2].json.body,
      );
    }
  });
  it("preserves structured Google Drive uploads in the projected documentUrl field", () => {
    const source = fixtures();
    const result = buildDevelopmentGmailWorkflows(
      source.intake,
      source.email,
      template,
    );
    const code = result.intake.nodes.find(
      (n) => n.name === "Normalize & Validate Excuse",
    ).parameters.jsCode;
    const output = new Function("$input", code)({
      all: () => [
        {
          json: {
            "Upload your Documents": [
              {
                id: "synthetic-file-id",
                name: "supporting-document.pdf",
                mimeType: "application/pdf",
              },
            ],
          },
        },
      ],
    });

    expect(output[0].json.payload.fields.documentUrl).toBe(
      "https://drive.google.com/open?id=synthetic-file-id",
    );
  });
  it("produces inactive development copies without production identities or executable exports", () => {
    const source = fixtures();
    const snapshot = structuredClone(source);
    const result = buildDevelopmentGmailWorkflows(
      source.intake,
      source.email,
      template,
    );
    for (const workflow of Object.values(result)) {
      expect(workflow.active).toBe(false);
      expect(workflow.pinData).toEqual({});
      expect(workflow.settings).toMatchObject({
        saveDataSuccessExecution: "all",
        saveDataErrorExecution: "all",
        saveManualExecutions: true,
      });
      expect(workflow.staticData).toBeUndefined();
      for (const n of workflow.nodes.filter(
        (n) => n.type === "n8n-nodes-base.httpRequest",
      ))
        expect(n.parameters.url).toContain("http://app:3000/");
    }
    const serialized = JSON.stringify(result);
    for (const sentinel of [
      "PINNED-APPLICANT",
      "EXPORTED-CODE",
      "PRODUCTION-SHEET",
      "PRODUCTION-CREDENTIAL",
      "production.example",
    ])
      expect(serialized).not.toContain(sentinel);
    expect(source).toEqual(snapshot);
    const gmail = result.email.nodes.find(
      (n) => n.name === "Send Approval Email",
    );
    expect(gmail.type).toBe("n8n-nodes-base.gmail");
    expect(gmail.parameters.sendTo).toBe("={{ $json.recipientEmail }}");
    expect(gmail.credentials).toBeUndefined();
    expect(
      result.email.connections["30-Minute Safety Sweep"].main[0][0].node,
    ).toBe("Claim Email Jobs");
  });
});
