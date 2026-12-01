import { afterEach, describe, expect, it, vi } from "vitest";
import { isEmployeeDepartmentEditingEnabled } from "./employee-department-editing";

afterEach(() => vi.unstubAllEnvs());
function enableTest() {
  vi.stubEnv("ENABLE_EMPLOYEE_DEPARTMENT_EDITING", "true");
  vi.stubEnv("LOCAL_DOCKER_DEPLOYMENT", "true");
  vi.stubEnv("SUPABASE_TEST_PROJECT_REF", "test-project");
  vi.stubEnv("SUPABASE_SOURCE_PROJECT_REF", "source-project");
  vi.stubEnv(
    "SUPABASE_DATABASE_URL",
    "postgresql://postgres.test-project:synthetic@aws-0-example.pooler.supabase.com:6543/postgres",
  );
}
describe("test-only employee department editing", () => {
  it("enables only for the explicitly configured test connection", () => {
    enableTest();
    expect(isEmployeeDepartmentEditingEnabled()).toBe(true);
  });
  it.each([
    ["ENABLE_EMPLOYEE_DEPARTMENT_EDITING", "false"],
    ["LOCAL_DOCKER_DEPLOYMENT", "false"],
    ["SUPABASE_TEST_PROJECT_REF", ""],
    ["SUPABASE_SOURCE_PROJECT_REF", "test-project"],
    [
      "SUPABASE_DATABASE_URL",
      "postgresql://postgres.source-project:synthetic@aws-0-example.pooler.supabase.com:6543/postgres",
    ],
    ["SUPABASE_DATABASE_URL", "invalid"],
  ])("disables editing when %s is unsafe or absent", (key, value) => {
    enableTest();
    vi.stubEnv(key, value);
    expect(isEmployeeDepartmentEditingEnabled()).toBe(false);
  });
});
