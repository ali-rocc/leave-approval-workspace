import { RequestsClient } from "@/app/requests/requests-client";
import { requirePageSession } from "@/lib/auth/server";
import { parseRequestLink } from "@/lib/domain/request-link";
import { isRequestQueueToolsEnabled } from "@/lib/config/request-queue-tools";
import { getDatabase } from "@/lib/database/client";
import { readBatch } from "@/lib/database/read-batch";
import { listEmployeeDepartments } from "@/lib/database/employee-repository";
import { listLeaveCategories } from "@/lib/database/leave-category-repository";
import { listApprovalRequests } from "@/lib/database/approval-repository";
import { requestListQuerySchema } from "@/lib/domain/approval";
import { parseRequestListPayload } from "@/lib/domain/approval-ui";

export const dynamic = "force-dynamic";

export default async function RequestsPage({
  searchParams,
}: {
  searchParams: Promise<{
    id?: string | string[];
    intent?: string | string[];
  }>;
}) {
  const requestLink = parseRequestLink(await searchParams);
  const session = await requirePageSession(
    ["manager", "hr_manager", "director"],
    requestLink.returnPath,
  );

  const queueToolsEnabled = isRequestQueueToolsEnabled();
  const database = await getDatabase();
  const [departments, storedCategories, requests] = await readBatch([
    () =>
      queueToolsEnabled
        ? listEmployeeDepartments(database)
        : Promise.resolve(undefined),
    () =>
      queueToolsEnabled ? listLeaveCategories(database) : Promise.resolve([]),
    () =>
      listApprovalRequests(
        database,
        session.user,
        requestListQuerySchema.parse({ limit: 50 }),
      ),
  ]);
  const categories = storedCategories
    .filter((category) => category.code !== "excuse")
    .map(({ code, name }) => ({ code, name }));
  return (
    <RequestsClient
      queueToolsEnabled={queueToolsEnabled}
      {...(departments ? { initialDepartments: departments } : {})}
      categories={categories}
      initialList={
        requests.kind === "ok"
          ? parseRequestListPayload({ data: requests })
          : undefined
      }
      // eslint-disable-next-line react-hooks/purity -- Timestamp this server read so an old prefetched snapshot can expire.
      initialListUpdatedAt={Date.now()}
      initialUser={{
        id: session.user.id,
        name: session.user.displayName,
        email: session.user.email,
        role: session.user.role,
        mustChangePassword: session.user.mustChangePassword,
      }}
      initialIntent={requestLink.intent}
      initialRequestId={requestLink.id}
    />
  );
}
