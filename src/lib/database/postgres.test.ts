import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPostgresEnvironment: vi.fn(),
  postgres: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("postgres", () => ({ default: mocks.postgres }));
vi.mock("@/lib/config/env", () => ({
  getPostgresEnvironment: mocks.getPostgresEnvironment,
}));

interface FakeClient {
  end: ReturnType<typeof vi.fn>;
  unsafe: ReturnType<typeof vi.fn>;
}

function createFakeClient(
  probe: () => Promise<unknown> = async () => [{ connected: 1 }],
): FakeClient {
  return {
    end: vi.fn(async () => undefined),
    unsafe: vi.fn(probe),
  };
}

function clearGlobalClientState() {
  const state = globalThis as typeof globalThis & {
    leaveCalendarPostgres?: unknown;
  };
  delete state.leaveCalendarPostgres;
}

beforeEach(() => {
  vi.resetModules();
  vi.restoreAllMocks();
  mocks.getPostgresEnvironment.mockReset();
  mocks.postgres.mockReset();
  clearGlobalClientState();
  mocks.getPostgresEnvironment.mockReturnValue({
    SUPABASE_DATABASE_URL: "postgresql://app:password@localhost:5432/postgres",
  });
});

describe("Postgres runtime client", () => {
  it("shares one postgres.js pool without issuing preflight queries", async () => {
    const client = createFakeClient();
    mocks.postgres.mockReturnValue(client);
    const { getPostgresClient } = await import("@/lib/database/postgres");

    await expect(getPostgresClient()).resolves.toBe(client);
    await expect(getPostgresClient()).resolves.toBe(client);
    expect(client.unsafe).not.toHaveBeenCalled();
    expect(mocks.postgres).toHaveBeenCalledTimes(1);
  });

  it("does not destroy or recreate the pool after an application query fails", async () => {
    const staleError = Object.assign(new Error("stale socket"), {
      code: "CONNECT_TIMEOUT",
    });
    const client = createFakeClient(async () => {
      throw staleError;
    });
    mocks.postgres.mockReturnValue(client);
    const { getPostgresClient } = await import("@/lib/database/postgres");

    const first = await getPostgresClient();
    await expect(first.unsafe("select 1")).rejects.toBe(staleError);
    await expect(getPostgresClient()).resolves.toBe(client);
    expect(client.unsafe).toHaveBeenCalledTimes(1);
    expect(client.end).not.toHaveBeenCalled();
    expect(mocks.postgres).toHaveBeenCalledTimes(1);
  });

  it("closes explicitly and creates a fresh pool on the next request", async () => {
    const firstClient = createFakeClient();
    const secondClient = createFakeClient();
    mocks.postgres
      .mockReturnValueOnce(firstClient)
      .mockReturnValueOnce(secondClient);
    const { closePostgresClient, getPostgresClient } =
      await import("@/lib/database/postgres");

    await expect(getPostgresClient()).resolves.toBe(firstClient);
    await closePostgresClient();
    await closePostgresClient();
    await expect(getPostgresClient()).resolves.toBe(secondClient);

    expect(firstClient.end).toHaveBeenCalledOnce();
    expect(firstClient.end).toHaveBeenCalledWith({ timeout: 5 });
    expect(secondClient.end).not.toHaveBeenCalled();
    expect(mocks.postgres).toHaveBeenCalledTimes(2);
  });

  it("configures verified TLS with the decoded Supabase CA", async () => {
    const certificate =
      "-----BEGIN CERTIFICATE-----\ntest-ca\n-----END CERTIFICATE-----";
    mocks.getPostgresEnvironment.mockReturnValue({
      SUPABASE_CA_CERT_BASE64: Buffer.from(certificate).toString("base64"),
      SUPABASE_DATABASE_URL:
        "postgresql://app:password@aws-0-region.pooler.supabase.com:6543/postgres",
    });
    const client = createFakeClient();
    mocks.postgres.mockReturnValue(client);
    const { getPostgresClient } = await import("@/lib/database/postgres");

    await getPostgresClient();

    expect(client.unsafe).not.toHaveBeenCalled();

    expect(mocks.postgres).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        ssl: {
          ca: certificate,
          rejectUnauthorized: true,
          servername: "aws-0-region.pooler.supabase.com",
        },
      }),
    );
  });

  it("keeps an explicit warning-only TLS fallback outside production", async () => {
    mocks.getPostgresEnvironment.mockReturnValue({
      SUPABASE_DATABASE_URL:
        "postgresql://app:password@aws-0-region.pooler.supabase.com:6543/postgres",
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const client = createFakeClient();
    mocks.postgres.mockReturnValue(client);
    const { getPostgresClient } = await import("@/lib/database/postgres");

    await getPostgresClient();

    expect(client.unsafe).not.toHaveBeenCalled();

    expect(warn).toHaveBeenCalledOnce();
    expect(mocks.postgres).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ ssl: "require" }),
    );
  });
});
