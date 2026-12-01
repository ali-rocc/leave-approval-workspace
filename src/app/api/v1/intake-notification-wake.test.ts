import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDatabase: vi.fn(() => ({ kind: "database" })),
  getServerEnvironment: vi.fn(() => ({
    N8N_INGESTION_SECRET: "i".repeat(32),
  })),
  handleExcuseRequestIngestion: vi.fn(),
  handleLeaveRequestIngestion: vi.fn(),
  wakeNotificationDelivery: vi.fn().mockResolvedValue({ kind: "delivered" }),
}));

vi.mock("@/lib/config/env", () => ({
  getServerEnvironment: mocks.getServerEnvironment,
}));
vi.mock("@/lib/database/client", () => ({
  getDatabase: mocks.getDatabase,
}));
vi.mock("@/lib/integrations/excuse-request-handler", () => ({
  handleExcuseRequestIngestion: mocks.handleExcuseRequestIngestion,
}));
vi.mock("@/lib/integrations/leave-request-handler", () => ({
  handleLeaveRequestIngestion: mocks.handleLeaveRequestIngestion,
}));
vi.mock("@/lib/integrations/notification-webhook", () => ({
  wakeNotificationDelivery: mocks.wakeNotificationDelivery,
}));

import { POST as submitExcuse } from "@/app/api/v1/excuse-requests/route";
import { POST as submitLeave } from "@/app/api/v1/leave-requests/route";

describe("intake notification webhook wake-up", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["leave", submitLeave, mocks.handleLeaveRequestIngestion],
    ["excuse", submitExcuse, mocks.handleExcuseRequestIngestion],
  ])("wakes n8n after successful %s intake", async (_kind, submit, handler) => {
    handler.mockResolvedValueOnce(
      Response.json(
        { data: { request: { id: "request-1" } } },
        { status: 201 },
      ),
    );

    const response = await submit(
      new Request("https://leave.example/api/v1/intake", { method: "POST" }),
    );

    expect(response.status).toBe(201);
    expect(mocks.wakeNotificationDelivery).toHaveBeenCalledOnce();
  });

  it("does not wake n8n after rejected intake", async () => {
    mocks.handleLeaveRequestIngestion.mockResolvedValueOnce(
      Response.json({ error: { code: "VALIDATION_FAILED" } }, { status: 422 }),
    );

    const response = await submitLeave(
      new Request("https://leave.example/api/v1/leave-requests", {
        method: "POST",
      }),
    );

    expect(response.status).toBe(422);
    expect(mocks.wakeNotificationDelivery).not.toHaveBeenCalled();
  });

  it("keeps the stored response authoritative when webhook delivery fails", async () => {
    mocks.handleExcuseRequestIngestion.mockResolvedValueOnce(
      Response.json(
        { data: { request: { id: "request-2" } } },
        { status: 201 },
      ),
    );
    mocks.wakeNotificationDelivery.mockResolvedValueOnce({ kind: "failed" });

    const response = await submitExcuse(
      new Request("https://leave.example/api/v1/excuse-requests", {
        method: "POST",
      }),
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      data: { request: { id: "request-2" } },
    });
  });
});
