import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

interface WorkflowNode {
  name: string;
  parameters: Record<string, unknown>;
  type: string;
}

interface WorkflowConnection {
  main: Array<Array<{ index: number; node: string; type: string }>>;
}

function readWorkflow(): {
  connections: Record<string, WorkflowConnection>;
  nodes: WorkflowNode[];
  pinData?: Record<string, unknown>;
  settings: Record<string, unknown>;
} {
  return JSON.parse(
    fs.readFileSync(
      path.resolve(
        process.cwd(),
        "n8n-local/workflows/approval-email-outbox.json",
      ),
      "utf8",
    ),
  ) as {
    connections: Record<string, WorkflowConnection>;
    nodes: WorkflowNode[];
    pinData?: Record<string, unknown>;
    settings: Record<string, unknown>;
  };
}

describe("generated approval email workflow", () => {
  it("uses an immediate authenticated webhook plus a 30-minute rescue sweep", () => {
    const workflow = readWorkflow();
    const webhook = workflow.nodes.find(
      (node) => node.name === "Notification Webhook",
    );
    const schedule = workflow.nodes.find(
      (node) => node.name === "30-Minute Safety Sweep",
    );

    expect(webhook).toMatchObject({
      type: "n8n-nodes-base.webhook",
      parameters: {
        authentication: "headerAuth",
        httpMethod: "POST",
        path: "leave-approval-notifications",
        responseMode: "onReceived",
      },
    });
    expect(schedule).toMatchObject({
      type: "n8n-nodes-base.scheduleTrigger",
      parameters: {
        rule: {
          interval: [{ field: "minutes", minutesInterval: 30 }],
        },
      },
    });
    expect(
      workflow.nodes.filter(
        (node) => node.type === "n8n-nodes-base.scheduleTrigger",
      ),
    ).toHaveLength(1);
    expect(
      workflow.connections["Notification Webhook"]?.main[0],
    ).toContainEqual(expect.objectContaining({ node: "Claim Email Jobs" }));
    expect(
      workflow.connections["30-Minute Safety Sweep"]?.main[0],
    ).toContainEqual(expect.objectContaining({ node: "Claim Email Jobs" }));
  });

  it("uses scoped header authentication for claim and acknowledgement", () => {
    const workflow = readWorkflow();
    const claim = workflow.nodes.find(
      (node) => node.name === "Claim Email Jobs",
    );
    const acknowledgement = workflow.nodes.find(
      (node) => node.name === "Acknowledge Delivery",
    );

    expect(claim?.parameters).toMatchObject({
      authentication: "genericCredentialType",
      body: JSON.stringify({
        leaseSeconds: 300,
        limit: 25,
        workerId: "n8n-email-delivery",
      }),
      genericAuthType: "httpHeaderAuth",
      method: "POST",
      url: "https://leave-workspace.example.com/api/v1/integrations/n8n/notifications/claim",
    });
    expect(acknowledgement?.parameters).toMatchObject({
      authentication: "genericCredentialType",
      genericAuthType: "httpHeaderAuth",
      method: "POST",
      url: "={{ 'https://leave-workspace.example.com/api/v1/integrations/n8n/notifications/' + $('Expand Claimed Jobs').item.json.id + '/ack' }}",
    });
    expect(JSON.stringify(workflow)).not.toMatch(/Bearer [A-Za-z0-9_-]{32,}/);
    expect(JSON.stringify(workflow)).not.toContain("$env");
  });

  it("sends server-rendered HTML and acknowledges only after Gmail", () => {
    const workflow = readWorkflow();
    const gmail = workflow.nodes.find(
      (node) => node.name === "Send Approval Email",
    );
    const acknowledgement = workflow.nodes.find(
      (node) => node.name === "Acknowledge Delivery",
    );

    expect(gmail).toMatchObject({
      type: "n8n-nodes-base.gmail",
      maxTries: 3,
      parameters: {
        emailType: "html",
        message: "={{ $json.html }}",
        operation: "send",
        sendTo: "={{ $json.recipientEmail }}",
        subject: "={{ $json.subject }}",
      },
      retryOnFail: true,
      waitBetweenTries: 3000,
    });
    expect(String(acknowledgement?.parameters.body)).toContain("leaseToken");
    expect(String(acknowledgement?.parameters.url)).not.toContain(" with ");
    expect(JSON.stringify(workflow)).not.toContain("/actions");
  });

  it("passes every claimed job straight to Gmail by recipientEmail", () => {
    const workflow = readWorkflow();
    const expand = workflow.nodes.find(
      (node) => node.name === "Expand Claimed Jobs",
    );
    const gmail = workflow.nodes.find(
      (node) => node.name === "Send Approval Email",
    );

    expect(workflow.connections["Expand Claimed Jobs"]?.main).toEqual([
      [
        {
          index: 0,
          node: "Send Approval Email",
          type: "main",
        },
      ],
    ]);
    expect(String(expand?.parameters.jsCode)).toContain(
      "return jobs.map((job) => ({ json: job }));",
    );
    expect(String(expand?.parameters.jsCode)).not.toContain(".filter(");
    expect(gmail?.parameters.sendTo).toBe("={{ $json.recipientEmail }}");
    expect(
      workflow.nodes.filter((node) =>
        [
          "n8n-nodes-base.filter",
          "n8n-nodes-base.if",
          "n8n-nodes-base.switch",
        ].includes(node.type),
      ),
    ).toEqual([]);
  });

  it("does not persist success or error payloads containing security links", () => {
    const workflow = readWorkflow();

    expect(workflow.settings).toMatchObject({
      saveDataErrorExecution: "none",
      saveDataSuccessExecution: "none",
    });
    expect(workflow.pinData ?? {}).toEqual({});
  });
});
