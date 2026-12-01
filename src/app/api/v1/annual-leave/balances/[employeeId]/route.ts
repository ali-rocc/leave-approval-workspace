import { authErrorResponse, privateJsonResponse } from "@/lib/auth/http";
import { requireApiSession } from "@/lib/auth/server";
import { getAnnualLeaveEmployeeDetail } from "@/lib/database/annual-leave-repository";
import { getDatabase } from "@/lib/database/client";
import { annualLeaveBalanceQuerySchema } from "@/lib/domain/annual-leave";
import { logServerError } from "@/lib/observability/server-error";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ employeeId: string }>;
}

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const session = await requireApiSession(request, [
    "viewer",
    "manager",
    "hr_manager",
    "director",
  ]);
  if (session instanceof Response) return session;

  const url = new URL(request.url);
  const parsed = annualLeaveBalanceQuerySchema.safeParse({
    ...(url.searchParams.has("year")
      ? { year: url.searchParams.get("year") }
      : {}),
  });
  if (!parsed.success) {
    return authErrorResponse(
      422,
      "VALIDATION_FAILED",
      "The annual leave year is invalid",
      parsed.error.issues.map((issue) => ({
        field: issue.path.join(".") || "$",
        message: issue.message,
      })),
    );
  }

  try {
    const { employeeId } = await context.params;
    const detail = await getAnnualLeaveEmployeeDetail(
      await getDatabase(),
      employeeId,
      parsed.data.year,
    );
    if (!detail) {
      return authErrorResponse(
        404,
        "EMPLOYEE_NOT_FOUND",
        "The employee annual leave balance was not found",
      );
    }
    return privateJsonResponse({ data: { detail } });
  } catch (error) {
    logServerError("annual_leave.employee_detail_failed", error);
    return authErrorResponse(
      500,
      "ANNUAL_LEAVE_DETAIL_FAILED",
      "The annual leave balance could not be loaded",
    );
  }
}
