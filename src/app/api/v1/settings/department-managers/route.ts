import { authErrorResponse, privateJsonResponse } from "@/lib/auth/http";
import { requireApiSession } from "@/lib/auth/server";
import { getDatabase } from "@/lib/database/client";
import { listDepartmentManagerSettings } from "@/lib/database/department-manager-repository";
import { logServerError } from "@/lib/observability/server-error";

export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const session = await requireApiSession(request, ["director"]);
  if (session instanceof Response) return session;

  try {
    return privateJsonResponse({
      data: await listDepartmentManagerSettings(await getDatabase()),
    });
  } catch (error) {
    logServerError("department_manager.settings_read_failed", error);
    return authErrorResponse(
      500,
      "DEPARTMENT_MANAGER_SETTINGS_FAILED",
      "Department supervisor routing could not be loaded",
    );
  }
}
