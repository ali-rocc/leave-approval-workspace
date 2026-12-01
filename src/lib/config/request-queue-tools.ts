/** This pilot is deliberately limited to the isolated Supabase test app. */
export function isRequestQueueToolsEnabled(): boolean {
  const testRef = process.env.SUPABASE_TEST_PROJECT_REF;
  if (
    process.env.ENABLE_REQUEST_QUEUE_TOOLS !== "true" ||
    process.env.LOCAL_DOCKER_DEPLOYMENT !== "true" ||
    process.env.APP_BASE_URL !== "http://127.0.0.1:3001" ||
    !testRef ||
    !process.env.SUPABASE_SOURCE_PROJECT_REF ||
    testRef === process.env.SUPABASE_SOURCE_PROJECT_REF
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
