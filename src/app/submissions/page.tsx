import { requirePageSession } from "@/lib/auth/server";
import { SubmissionsClient } from "@/app/submissions/submissions-client";
import { getDatabase } from "@/lib/database/client";
import { readBatch } from "@/lib/database/read-batch";
import { listEmployeeDepartments } from "@/lib/database/employee-repository";
import { listLeaveCategories } from "@/lib/database/leave-category-repository";
import { listSubmissions } from "@/lib/database/intake-repository";
import { submissionQuerySchema } from "@/lib/domain/intake";

export const dynamic = "force-dynamic";
export default async function SubmissionsPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string }>;
}) {
  const { id } = await searchParams;
  const safeId = id && /^[a-f0-9-]{36}$/iu.test(id) ? id : null;
  const session = await requirePageSession(
    ["hr_manager", "director"],
    safeId ? `/submissions?id=${safeId}` : "/submissions",
  );
  const database = await getDatabase();
  const [departments, categories, initialList] = await readBatch([
    () => listEmployeeDepartments(database),
    () => listLeaveCategories(database),
    () =>
      listSubmissions(database, session.user, submissionQuerySchema.parse({})),
  ]);
  return (
    <SubmissionsClient
      initialList={initialList}
      // eslint-disable-next-line react-hooks/purity -- Timestamp this server read so an old prefetched snapshot can expire.
      initialListUpdatedAt={Date.now()}
      departments={departments}
      categories={categories
        .filter((category) => category.isActive && category.code !== "excuse")
        .map((category) => ({ code: category.code, name: category.name }))}
      testMailboxUrl={
        process.env.LOCAL_DOCKER_DEPLOYMENT === "true" &&
        process.env.APP_BASE_URL === "http://127.0.0.1:3001" &&
        process.env.N8N_NOTIFICATION_WEBHOOK_URL ===
          "http://n8n:5678/webhook/test-mailpit-notifications"
          ? "http://127.0.0.1:8026"
          : null
      }
      initialId={safeId}
      user={{
        id: session.user.id,
        name: session.user.displayName,
        email: session.user.email,
        role: session.user.role,
        mustChangePassword: session.user.mustChangePassword,
      }}
    />
  );
}
