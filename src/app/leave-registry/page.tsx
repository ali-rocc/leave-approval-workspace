import { LeaveRegistryClient } from "@/app/leave-registry/leave-registry-client";
import {
  buildRegistryApiQuery,
  parseRegistrySearchParams,
} from "@/app/leave-registry/registry-filters";
import { requirePageSession } from "@/lib/auth/server";
import { getDatabase } from "@/lib/database/client";
import { readBatch } from "@/lib/database/read-batch";
import { listLeaveCategories } from "@/lib/database/leave-category-repository";
import { listDepartments } from "@/lib/database/department-repository";
import { listApprovalRequests } from "@/lib/database/approval-repository";
import { requestListQuerySchema } from "@/lib/domain/approval";
import { parseRequestListPayload } from "@/lib/domain/approval-ui";

export const dynamic = "force-dynamic";

export default async function LeaveRegistryPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const filters = parseRegistrySearchParams(await searchParams);
  const session = await requirePageSession(
    ["manager", "hr_manager", "director"],
    "/leave-registry",
  );

  const sql = await getDatabase();
  const [categories, departments, requests] = await readBatch([
    () => listLeaveCategories(sql),
    () => listDepartments(sql),
    () =>
      listApprovalRequests(
        sql,
        session.user,
        requestListQuerySchema.parse({
          ...Object.fromEntries(
            new URLSearchParams(buildRegistryApiQuery(filters)),
          ),
          limit: 100,
          offset: 0,
        }),
      ),
  ]);
  return (
    <LeaveRegistryClient
      initialList={
        requests.kind === "ok"
          ? parseRequestListPayload({ data: requests })
          : undefined
      }
      // eslint-disable-next-line react-hooks/purity -- Timestamp this server read so an old prefetched snapshot can expire.
      initialListUpdatedAt={Date.now()}
      departments={departments}
      categories={categories
        .filter((category) => category.code !== "excuse")
        .map(({ code, name, isActive }) => ({ code, name, isActive }))}
      initialFilters={filters}
      initialUser={{
        email: session.user.email,
        id: session.user.id,
        mustChangePassword: session.user.mustChangePassword,
        name: session.user.displayName,
        role: session.user.role,
      }}
    />
  );
}
