import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({
  receiveSubmission: vi.fn(),
  processIntakeSubmissions: vi.fn(),
  getIntakeCheckpoint: vi.fn(),
}));
vi.mock("@/lib/database/intake-repository", async (original) => ({
  ...(await original<typeof import("@/lib/database/intake-repository")>()),
  ...mocks,
}));
import { handleIntakeIntegration } from "./intake-handler";
import type { PostgresClient } from "@/lib/database/postgres";

const secret = "test-intake-signing-secret";
const timestamp = "2026-11-14T12:00:00.000Z";
function request(
  body: string,
  signature = createHmac("sha256", secret)
    .update(`${timestamp}.${body}`)
    .digest("hex"),
) {
  return new Request(
    "http://localhost/api/v1/integrations/n8n/intake/submissions",
    {
      method: "POST",
      body,
      headers: {
        "X-Leave-Timestamp": timestamp,
        "X-Leave-Signature": `sha256=${signature}`,
      },
    },
  );
}
const databaseProvider = vi.fn(async () => ({}) as PostgresClient);
const dependencies = { secret, databaseProvider, now: Date.parse(timestamp) };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.processIntakeSubmissions.mockResolvedValue([]);
});
describe("signed durable intake boundary", () => {
  it("rejects invalid signatures before touching the database", async () => {
    expect(
      (
        await handleIntakeIntegration(
          request("{}", "0".repeat(64)),
          "submissions",
          dependencies,
        )
      ).status,
    ).toBe(401);
    expect(databaseProvider).not.toHaveBeenCalled();
  });
  it("rejects malformed source metadata but accepts invalid applicant fields", async () => {
    const bad = request(
      JSON.stringify({ sourceId: "s", rowNumber: 1, fields: {} }),
    );
    expect(
      (await handleIntakeIntegration(bad, "submissions", dependencies)).status,
    ).toBe(422);
    expect(databaseProvider).not.toHaveBeenCalled();
    mocks.receiveSubmission.mockResolvedValue({
      submissionId: "id",
      state: "received",
      requestId: null,
      replay: false,
    });
    mocks.processIntakeSubmissions.mockRejectedValue(
      new Error("Temporary failure"),
    );
    const good = request(
      JSON.stringify({
        sourceId: "s",
        rowNumber: 2,
        fields: { employeeEmail: "wrong", nationalId: "secret" },
      }),
    );
    const response = await handleIntakeIntegration(
      good,
      "submissions",
      dependencies,
    );
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      data: { state: "received" },
    });
    expect(mocks.receiveSubmission.mock.calls[0]?.[1]).toEqual({
      sourceId: "s",
      rowNumber: 2,
      fields: { employeeEmail: "wrong" },
    });
  });
});
