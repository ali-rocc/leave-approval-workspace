import { afterEach, describe, it, expect, vi } from "vitest";
import { isServiceLeaveEnabled } from "./service-leave";
afterEach(() => vi.unstubAllEnvs());
function testEnvironment() {
  for (const [key, value] of Object.entries({
    ENABLE_SERVICE_LEAVE: "true",
    LOCAL_DOCKER_DEPLOYMENT: "true",
    APP_BASE_URL: "http://127.0.0.1:3001",
    SUPABASE_TEST_PROJECT_REF: "synthetictestprojecta",
    SUPABASE_SOURCE_PROJECT_REF: "syntheticsourceproja",
    SUPABASE_DATABASE_URL:
      "postgresql://postgres.synthetictestprojecta:example@aws-1-ap-northeast-1.pooler.supabase.com:6543/postgres",
  }))
    vi.stubEnv(key, value);
}
describe("test-only service leave gate", () => {
  it("rejects a test project that is also the protected source", () => {
    testEnvironment();
    vi.stubEnv("SUPABASE_SOURCE_PROJECT_REF", "synthetictestprojecta");
    expect(isServiceLeaveEnabled()).toBe(false);
  });
  it("requires the exact isolated project and app", () => {
    testEnvironment();
    expect(isServiceLeaveEnabled()).toBe(true);
    vi.stubEnv(
      "SUPABASE_DATABASE_URL",
      "postgresql://postgres.syntheticsourceproja:example@aws-1-ap-northeast-1.pooler.supabase.com:6543/postgres",
    );
    expect(isServiceLeaveEnabled()).toBe(false);
  });
  it.each([
    "ENABLE_SERVICE_LEAVE",
    "LOCAL_DOCKER_DEPLOYMENT",
    "APP_BASE_URL",
    "SUPABASE_TEST_PROJECT_REF",
    "SUPABASE_SOURCE_PROJECT_REF",
  ])("fails closed without %s", (key) => {
    testEnvironment();
    vi.stubEnv(key, "");
    expect(isServiceLeaveEnabled()).toBe(false);
  });
});
