/** Deliberately unavailable to production, even if the feature flag is copied. */
export function isServiceLeaveEnabled(): boolean {
  const testRef = process.env.SUPABASE_TEST_PROJECT_REF;
  const sourceRef = process.env.SUPABASE_SOURCE_PROJECT_REF;
  if (
    process.env.ENABLE_SERVICE_LEAVE !== "true" ||
    process.env.LOCAL_DOCKER_DEPLOYMENT !== "true" ||
    process.env.APP_BASE_URL !== "http://127.0.0.1:3001" ||
    !testRef ||
    !sourceRef ||
    testRef === sourceRef
  )
    return false;
  try {
    const url = new URL(process.env.SUPABASE_DATABASE_URL ?? "");
    return (
      url.hostname.endsWith(".pooler.supabase.com") &&
      url.username === `postgres.${testRef}`
    );
  } catch {
    return false;
  }
}
