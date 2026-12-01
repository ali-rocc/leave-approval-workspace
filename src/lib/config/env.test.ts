import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const originalNodeEnvironment = process.env.NODE_ENV;
const originalDatabaseUrl = process.env.SUPABASE_DATABASE_URL;
const originalCaCertificate = process.env.SUPABASE_CA_CERT_BASE64;
const originalLocalDockerDeployment = process.env.LOCAL_DOCKER_DEPLOYMENT;

function restoreEnvironmentVariable(
  name:
    | "LOCAL_DOCKER_DEPLOYMENT"
    | "NODE_ENV"
    | "SUPABASE_CA_CERT_BASE64"
    | "SUPABASE_DATABASE_URL",
  value: string | undefined,
) {
  const environment = process.env as Record<string, string | undefined>;
  if (value === undefined) delete environment[name];
  else environment[name] = value;
}

const setEnvironmentVariable = restoreEnvironmentVariable;

afterEach(() => {
  restoreEnvironmentVariable("NODE_ENV", originalNodeEnvironment);
  restoreEnvironmentVariable(
    "LOCAL_DOCKER_DEPLOYMENT",
    originalLocalDockerDeployment,
  );
  restoreEnvironmentVariable("SUPABASE_DATABASE_URL", originalDatabaseUrl);
  restoreEnvironmentVariable("SUPABASE_CA_CERT_BASE64", originalCaCertificate);
  vi.resetModules();
});

describe("Postgres environment", () => {
  it.each(["true", undefined])(
    "allows session pooling only for the explicit Docker runtime (%s)",
    async (docker) => {
      setEnvironmentVariable("NODE_ENV", "production");
      setEnvironmentVariable("LOCAL_DOCKER_DEPLOYMENT", docker);
      setEnvironmentVariable(
        "SUPABASE_DATABASE_URL",
        "postgresql://app:password@aws-0-region.pooler.supabase.com:5432/postgres",
      );
      setEnvironmentVariable(
        "SUPABASE_CA_CERT_BASE64",
        Buffer.from(
          "-----BEGIN CERTIFICATE-----\ntest-ca\n-----END CERTIFICATE-----",
        ).toString("base64"),
      );
      const { getPostgresEnvironment } = await import("@/lib/config/env");
      if (docker)
        expect(getPostgresEnvironment().SUPABASE_DATABASE_URL).toContain(
          ":5432/",
        );
      else
        expect(() => getPostgresEnvironment()).toThrow(
          "transaction-pooler URL",
        );
    },
  );

  it("requires a CA certificate for a remote production database", async () => {
    setEnvironmentVariable("NODE_ENV", "production");
    setEnvironmentVariable(
      "SUPABASE_DATABASE_URL",
      "postgresql://app:password@aws-0-region.pooler.supabase.com:6543/postgres",
    );
    setEnvironmentVariable("SUPABASE_CA_CERT_BASE64", undefined);

    const { getPostgresEnvironment } = await import("@/lib/config/env");

    expect(() => getPostgresEnvironment()).toThrow(
      "SUPABASE_CA_CERT_BASE64 is required",
    );
  });

  it("accepts a base64-encoded PEM CA in production", async () => {
    setEnvironmentVariable("NODE_ENV", "production");
    setEnvironmentVariable(
      "SUPABASE_DATABASE_URL",
      "postgresql://app:password@aws-0-region.pooler.supabase.com:6543/postgres",
    );
    setEnvironmentVariable(
      "SUPABASE_CA_CERT_BASE64",
      Buffer.from(
        "-----BEGIN CERTIFICATE-----\ntest-ca\n-----END CERTIFICATE-----",
      ).toString("base64"),
    );

    const { getPostgresEnvironment } = await import("@/lib/config/env");

    expect(getPostgresEnvironment().SUPABASE_CA_CERT_BASE64).toBe(
      process.env.SUPABASE_CA_CERT_BASE64,
    );
  });

  it.each([undefined, "", "  "])(
    "accepts the explicit local Docker database with an unset certificate (%s)",
    async (certificate) => {
      setEnvironmentVariable("NODE_ENV", "production");
      setEnvironmentVariable("LOCAL_DOCKER_DEPLOYMENT", "true");
      setEnvironmentVariable(
        "SUPABASE_DATABASE_URL",
        "postgresql://leave_calendar:password@postgres:5432/leave_calendar",
      );
      setEnvironmentVariable("SUPABASE_CA_CERT_BASE64", certificate);

      const { getPostgresEnvironment } = await import("@/lib/config/env");

      expect(getPostgresEnvironment().SUPABASE_CA_CERT_BASE64).toBeUndefined();
    },
  );

  it("rejects configured values that do not decode to a PEM certificate", async () => {
    setEnvironmentVariable("NODE_ENV", "development");
    setEnvironmentVariable(
      "SUPABASE_DATABASE_URL",
      "postgresql://app:password@aws-0-region.pooler.supabase.com:6543/postgres",
    );
    setEnvironmentVariable(
      "SUPABASE_CA_CERT_BASE64",
      Buffer.from("not a certificate").toString("base64"),
    );

    const { getPostgresEnvironment } = await import("@/lib/config/env");

    expect(() => getPostgresEnvironment()).toThrow(
      "Must be a base64-encoded PEM certificate",
    );
  });

  it("retains the documented remote-development compatibility fallback", async () => {
    setEnvironmentVariable("NODE_ENV", "development");
    setEnvironmentVariable(
      "SUPABASE_DATABASE_URL",
      "postgresql://app:password@aws-0-region.pooler.supabase.com:6543/postgres",
    );
    setEnvironmentVariable("SUPABASE_CA_CERT_BASE64", undefined);

    const { getPostgresEnvironment } = await import("@/lib/config/env");

    expect(getPostgresEnvironment().SUPABASE_CA_CERT_BASE64).toBeUndefined();
  });
});
