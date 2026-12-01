import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { projectFormValues } from "@/lib/domain/intake";
import productionLayout from "../../../n8n-local/fixtures/unified-production-layout.sample.json";
interface WorkflowNode {
  name: string;
  parameters: { jsCode?: string; options?: unknown };
  type: string;
  onError?: string;
}
const workflow = JSON.parse(
  fs.readFileSync("n8n-local/v2/durable-google-sheets.json", "utf8"),
) as { active: boolean; nodes: WorkflowNode[] };
const code = (name: string) =>
  workflow.nodes.find((node) => node.name === name)!.parameters.jsCode!;
describe("V2 Sheets template", () => {
  it("projects a mixed batch independently without rejecting invalid form values", () => {
    const rows = [
      { row_number: 39, ...productionLayout.leave },
      {
        row_number: 40,
        ...productionLayout.excuse,
        "Upload your Documents رفع المستندات المطلوبة": [
          {
            webViewLink:
              "https://drive.google.com/file/d/synthetic-excuse-object/view",
          },
        ],
      },
      {
        row_number: 41,
        "Employee Name": "Sample",
        "Employee Email": "wrong",
        "National/Iqama ID": "sensitive",
        "Excuse Date": "bad date",
      },
      {
        row_number: 42,
        "Employee Name": "Another",
        "Employee Email": "another@example.test",
        Notes: "Test",
      },
    ];
    const execute = new Function("$input", "$", code("Keep permitted fields"));
    const projected = execute(
      { all: () => rows.map((json) => ({ json })) },
      () => ({
        first: () => ({ json: { data: { sourceId: "source", nextRow: 39 } } }),
      }),
    );
    expect(projected).toEqual(
      rows.map((row, item) => ({
        json: {
          sourceId: "source",
          rowNumber: row.row_number,
          fields: projectFormValues(row),
        },
        pairedItem: { item },
      })),
    );
    expect(JSON.stringify(projected)).not.toContain("sensitive");
    const envelopes = new Function("$input", code("Prepare receipt"))({
      all: () => projected,
    });
    expect(JSON.parse(envelopes[2].json.body).fields.employeeEmail).toBe(
      "wrong",
    );
    expect(envelopes[0].json.signatureInput).toBe(
      envelopes[0].json.timestamp + "." + envelopes[0].json.body,
    );
  });
  it("uses physical row identity and continues on individual delivery failure", () => {
    const execute = new Function("$input", "$", code("Keep permitted fields"));
    expect(() =>
      execute(
        { all: () => [{ json: { Name: "Missing row number" } }] },
        () => ({ first: () => ({ json: { data: { nextRow: 2 } } }) }),
      ),
    ).toThrow("row_number");
    expect(
      workflow.nodes.find((n) => n.name === "Save submission")?.onError,
    ).toBe("continueRegularOutput");
    expect(workflow.active).toBe(false);
  });
});
