/** Enable the pilot only in the isolated Supabase test stack. */
export function isEmployeeDepartmentEditingEnabled(): boolean {
  if (
    process.env.ENABLE_EMPLOYEE_DEPARTMENT_EDITING !== "true" ||
    process.env.LOCAL_DOCKER_DEPLOYMENT !== "true" ||
    !process.env.SUPABASE_TEST_PROJECT_REF ||
    !process.env.SUPABASE_SOURCE_PROJECT_REF ||
    process.env.SUPABASE_TEST_PROJECT_REF ===
      process.env.SUPABASE_SOURCE_PROJECT_REF
  )
    return false;
  try {
    const url = new URL(process.env.SUPABASE_DATABASE_URL ?? "");
    return (
      url.hostname.endsWith(".pooler.supabase.com") &&
      url.username === `postgres.${process.env.SUPABASE_TEST_PROJECT_REF}`
    );
  } catch {
    return false;
  }
}
