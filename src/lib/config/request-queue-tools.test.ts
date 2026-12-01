import { afterEach, expect, it, vi } from "vitest";
import { isRequestQueueToolsEnabled } from "./request-queue-tools";

afterEach(() => vi.unstubAllEnvs());
function enable() {
  vi.stubEnv("ENABLE_REQUEST_QUEUE_TOOLS", "true");
  vi.stubEnv("LOCAL_DOCKER_DEPLOYMENT", "true");
  vi.stubEnv("APP_BASE_URL", "http://127.0.0.1:3001");
  vi.stubEnv("SUPABASE_TEST_PROJECT_REF", "test-project");
  vi.stubEnv("SUPABASE_SOURCE_PROJECT_REF", "source-project");
  vi.stubEnv(
    "SUPABASE_DATABASE_URL",
    "postgresql://postgres.test-project:synthetic@aws-0-example.pooler.supabase.com:6543/postgres",
  );
}
it("enables review groups only for the isolated test connection", () => {
  enable();
  expect(isRequestQueueToolsEnabled()).toBe(true);
});
it.each([
  ["ENABLE_REQUEST_QUEUE_TOOLS", "false"],
  ["LOCAL_DOCKER_DEPLOYMENT", "false"],
  ["APP_BASE_URL", "https://production.example"],
  ["SUPABASE_TEST_PROJECT_REF", ""],
  ["SUPABASE_SOURCE_PROJECT_REF", "test-project"],
  ["SUPABASE_TEST_PROJECT_REF", "syntheticsourceproja"],
  [
    "SUPABASE_DATABASE_URL",
    "postgresql://postgres.source-project:synthetic@aws-0-example.pooler.supabase.com:6543/postgres",
  ],
  ["SUPABASE_DATABASE_URL", "invalid"],
])("disables queue tools when %s is unsafe or absent", (key, value) => {
  enable();
  vi.stubEnv(key, value);
  expect(isRequestQueueToolsEnabled()).toBe(false);
});
