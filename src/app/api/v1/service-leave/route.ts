import { requireApiSession } from "@/lib/auth/server";
import { isServiceLeaveEnabled } from "@/lib/config/service-leave";
import { getPostgresClient } from "@/lib/database/postgres";
import { listServiceEmployees } from "@/lib/database/service-leave-repository";
import { privateJsonResponse } from "@/lib/auth/http";
export const runtime = "nodejs";
export async function GET(request: Request) {
  const session = await requireApiSession(request, [
    "director",
    "hr_manager",
    "manager",
    "viewer",
  ]);
  if (session instanceof Response) return session;
  if (!isServiceLeaveEnabled())
    return Response.json(
      { error: { message: "Feature disabled" } },
      { status: 403 },
    );
  return privateJsonResponse({
    data: { employees: await listServiceEmployees(await getPostgresClient()) },
  });
}
