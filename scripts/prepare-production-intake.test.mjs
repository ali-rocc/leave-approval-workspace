import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { buildProductionBundle } from "./prepare-production-intake.mjs";

const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const templates = {
  intake: read("n8n-local/v2/durable-google-sheets.json"),
  recovery: read("n8n-local/v2/recover-submissions.json"),
  email: read("n8n-local/workflows/approval-email-outbox.json"),
};
const origin = "http://host.docker.internal:3000";
const node = (name, type, parameters = {}, auth) => ({
  name,
  type: `n8n-nodes-base.${type}`,
  parameters,
  ...(auth
    ? {
        credentials: {
          [auth]: {
            id: `test-${auth}`,
            name: `Synthetic ${auth}`,
            data: "must-not-copy",
          },
        },
      }
    : {}),
});
function exportsFixture() {
  return {
    intake: {
      id: "existingIntake",
      active: true,
      staticData: { lastRow: 500 },
      pinData: {
        response: [{ json: { employeeName: "DO NOT COPY PINNED ANSWER" } }],
      },
      nodes: [
        node(
          "Google Sheets Trigger",
          "googleSheetsTrigger",
          {
            documentId: { value: "synthetic-spreadsheet" },
            sheetName: { value: 123456 },
          },
          "googleSheetsTriggerOAuth2Api",
        ),
        node("HMAC Leave SHA-256", "crypto", {}, "crypto"),
        node("HMAC Excuse SHA-256", "crypto", {}, "crypto"),
        node("POST Leave Request", "httpRequest", {
          url: origin + "/api/v1/leave-requests",
        }),
        node("POST Excuse Request", "httpRequest", {
          url: origin + "/api/v1/excuse-requests",
        }),
        node("Normalize & Validate Excuse", "code", {
          jsCode: "throw new Error('DO NOT COPY EXPORTED CODE')",
        }),
      ],
    },
    email: {
      id: "existingEmail",
      active: true,
      nodes: [
        node(
          "Notification Webhook",
          "webhook",
          { path: "leave-approval-notifications" },
          "httpHeaderAuth",
        ),
        node(
          "Claim Email Jobs",
          "httpRequest",
          { url: origin + "/api/v1/integrations/n8n/notifications/claim" },
          "httpHeaderAuth",
        ),
        node("Acknowledge Delivery", "httpRequest", {}, "httpHeaderAuth"),
        node("Send Approval Email", "gmail", {}, "gmailOAuth2"),
      ],
    },
  };
}
describe("production V2 bundle preparation", () => {
  it("reuses compatible references and deployment values without copying applicant data, executable exports or activation state", () => {
    const fixture = exportsFixture();
    const bundle = buildProductionBundle(
      fixture.intake,
      fixture.email,
      templates,
    );
    const serialized = JSON.stringify(bundle);
    expect(serialized).not.toContain("DO NOT COPY");
    expect(serialized).not.toContain("must-not-copy");
    expect(serialized).not.toContain("staticData");
    expect(bundle.source).toMatchObject({
      spreadsheetId: "synthetic-spreadsheet",
      worksheetId: "123456",
      firstNewRow: null,
      appOrigin: origin,
    });
    for (const workflow of Object.values(bundle.workflows)) {
      expect(workflow.active).toBe(false);
      expect(workflow.pinData).toEqual({});
      expect(workflow.settings.saveDataErrorExecution).toBe("none");
      expect(workflow.settings.saveDataSuccessExecution).toBe("none");
      expect(workflow.settings.saveManualExecutions).toBe(false);
      expect([fixture.intake.id, fixture.email.id]).not.toContain(workflow.id);
    }
    const intake = bundle.workflows["durable-google-sheets.json"];
    expect(
      intake.nodes.find((n) => n.name === "Read response rows").credentials,
    ).toBeUndefined();
    expect(
      intake.nodes.find((n) => n.name === "Sign receipt").credentials,
    ).toEqual({ crypto: { id: "test-crypto", name: "Synthetic crypto" } });
    const configuration = intake.nodes.find((n) => n.name === "Configuration");
    expect(new Function(configuration.parameters.jsCode)()[0].json).toEqual({
      appOrigin: origin,
      sourceId: bundle.source.sourceId,
    });
    const email = bundle.workflows["email-outbox.json"];
    expect(
      email.nodes.find((n) => n.name === "Claim Email Jobs").parameters.url,
    ).toBe(origin + "/api/v1/integrations/n8n/notifications/claim");
    expect(email.connections["30-Minute Safety Sweep"].main[0][0].node).toBe(
      "Claim Email Jobs",
    );
    expect(
      email.nodes.find((n) => n.name === "Notification Webhook").parameters
        .path,
    ).toBe("leave-approval-notifications");
    expect(
      email.nodes.find((n) => n.name === "Send Approval Email").credentials
        .gmailOAuth2.id,
    ).toBe("test-gmailOAuth2");
    const ack = email.nodes.find((n) => n.name === "Acknowledge Delivery")
      .parameters.url;
    expect(
      new Function("$", `return ${ack.slice(3, -2)};`)(() => ({
        item: { json: { id: "synthetic-job" } },
      })),
    ).toBe(origin + "/api/v1/integrations/n8n/notifications/synthetic-job/ack");
    expect(fixture.intake.active).toBe(true);
    expect(
      templates.intake.nodes.find((n) => n.name === "Configuration").parameters
        .jsCode,
    ).toContain("REPLACE_WITH_REGISTERED_SOURCE_ID");
  });
  it("rejects inconsistent app origins or signing credentials", () => {
    const fixture = exportsFixture();
    fixture.email.nodes.find(
      (n) => n.name === "Claim Email Jobs",
    ).parameters.url =
      "https://another.example/api/v1/integrations/n8n/notifications/claim";
    expect(() =>
      buildProductionBundle(fixture.intake, fixture.email, templates),
    ).toThrow("different applications");
    const other = exportsFixture();
    other.intake.nodes.find(
      (n) => n.name === "HMAC Excuse SHA-256",
    ).credentials.crypto.id = "different-secret-reference";
    expect(() =>
      buildProductionBundle(other.intake, other.email, templates),
    ).toThrow("signing credentials differ");
  });
});
