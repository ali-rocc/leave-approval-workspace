import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { afterAll as after, test } from "vitest";
import {
  root,
  targetConnection,
  projectReference,
} from "./supabase-test-config.mjs";

const folder = fs.mkdtempSync(path.join(tmpdir(), "supabase-config-test-"));
const caFile = path.join(folder, "ca.crt");
fs.writeFileSync(
  caFile,
  "-----BEGIN CERTIFICATE-----\nTEST ONLY\n-----END CERTIFICATE-----\n",
);
const testRef = "testprojectreference";
const sourceRef = "sourceprojectreference";
const config = {
  SUPABASE_TEST_PROJECT_REF: testRef,
  SUPABASE_SOURCE_PROJECT_REF: sourceRef,
  SUPABASE_TEST_DATABASE_URL: `postgresql://postgres.${testRef}:[YOUR-PASSWORD]@aws-0-example.pooler.supabase.com:5432/postgres`,
  SUPABASE_TEST_DATABASE_PASSWORD: "Synthetic ' password $ # @ : /",
  SUPABASE_TEST_CA_FILE: caFile,
};
after(() => {
  // Delete only the explicit files this suite created; no recursive filesystem operations.
  for (const name of ["ca.crt", "server.js"]) {
    const file = path.join(folder, name);
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
  fs.rmdirSync(folder);
});

test("accepts the explicitly selected test project and safely encodes its password", () => {
  const result = targetConnection(config);
  assert.equal(result.ref, testRef);
  assert.equal(
    decodeURIComponent(new URL(result.url).password),
    config.SUPABASE_TEST_DATABASE_PASSWORD,
  );
  assert.ok(!result.url.includes("'"));
  assert.ok(!result.url.includes("$"));
  assert.equal(projectReference(result.url), testRef);
  assert.equal(
    projectReference(
      `postgresql://postgres:synthetic@db.${sourceRef}.supabase.co:5432/postgres`,
    ),
    sourceRef,
  );
});

test("rejects the protected source even when direct and pooled hosts differ", () => {
  for (const connection of [
    `postgresql://postgres.${sourceRef}:synthetic@aws-0-example.pooler.supabase.com:5432/postgres`,
    `postgresql://postgres:synthetic@db.${sourceRef}.supabase.co:5432/postgres`,
  ])
    assert.throws(
      () =>
        targetConnection({ ...config, SUPABASE_TEST_DATABASE_URL: connection }),
      /does not match/,
    );
  assert.throws(
    () => targetConnection({ ...config, SUPABASE_TEST_PROJECT_REF: sourceRef }),
    /different/,
  );
});

test("rejects missing credentials, unverified TLS and the wrong connection mode", () => {
  for (const change of [
    { SUPABASE_TEST_DATABASE_URL: "" },
    { SUPABASE_TEST_DATABASE_URL: `https://${testRef}.supabase.co` },
    { SUPABASE_TEST_DATABASE_PASSWORD: "" },
    { SUPABASE_TEST_CA_FILE: "missing-test-certificate.crt" },
    {
      SUPABASE_TEST_DATABASE_URL: config.SUPABASE_TEST_DATABASE_URL.replace(
        ":5432/",
        ":6543/",
      ),
    },
    {
      SUPABASE_TEST_DATABASE_URL:
        config.SUPABASE_TEST_DATABASE_URL + "?sslmode=disable",
    },
  ])
    assert.throws(() => targetConnection({ ...config, ...change }));
});

test("container guard refuses production and external notification routing before starting the app", () => {
  fs.writeFileSync(
    path.join(folder, "server.js"),
    "console.log('TEST_SERVER_STARTED');\n",
  );
  const environment = {
    ...process.env,
    SUPABASE_TEST_PROJECT_REF: testRef,
    SUPABASE_SOURCE_PROJECT_REF: sourceRef,
    SUPABASE_DATABASE_URL: `postgresql://postgres.${testRef}:synthetic@aws-0-example.pooler.supabase.com:5432/postgres`,
    SUPABASE_CA_CERT_BASE64: Buffer.from("synthetic certificate").toString(
      "base64",
    ),
    APP_BASE_URL: "http://127.0.0.1:3001",
    N8N_NOTIFICATION_WEBHOOK_URL:
      "http://n8n:5678/webhook/test-mailpit-notifications",
  };
  const run = (change) =>
    spawnSync(
      process.execPath,
      [path.join(root, "scripts/supabase-test-start-guard.mjs")],
      {
        cwd: folder,
        env: { ...environment, ...change },
        encoding: "utf8",
      },
    );
  const accepted = run({});
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.ok(accepted.stdout.includes("TEST_SERVER_STARTED"));
  for (const change of [
    {
      SUPABASE_DATABASE_URL: environment.SUPABASE_DATABASE_URL.replace(
        ":5432/",
        ":6543/",
      ),
    },
    {
      SUPABASE_DATABASE_URL: environment.SUPABASE_DATABASE_URL.replace(
        testRef,
        sourceRef,
      ),
    },
    { SUPABASE_SOURCE_PROJECT_REF: testRef },
    { SUPABASE_CA_CERT_BASE64: "" },
    { APP_BASE_URL: "https://production.example.com" },
    {
      N8N_NOTIFICATION_WEBHOOK_URL:
        "https://production.example.com/webhook/notifications",
    },
  ]) {
    const rejected = run(change);
    assert.equal(rejected.status, 1);
    assert.ok(!rejected.stdout.includes("TEST_SERVER_STARTED"));
    assert.ok(!rejected.stderr.includes("postgresql://"));
  }
});
