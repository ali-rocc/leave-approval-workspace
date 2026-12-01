import { authErrorResponse, privateJsonResponse } from "@/lib/auth/http";
import { requireApiSession } from "@/lib/auth/server";
import { getDatabase } from "@/lib/database/client";
import { getEmployeeExcuseBalance } from "@/lib/database/excuse-balance-repository";
import { excuseBalanceQuerySchema } from "@/lib/domain/excuse-balance";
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
  const parsed = excuseBalanceQuerySchema.safeParse({
    ...(url.searchParams.has("month")
      ? { month: url.searchParams.get("month") }
      : {}),
  });
  if (!parsed.success) {
    return authErrorResponse(
      422,
      "VALIDATION_FAILED",
      "The excuse allowance month is invalid",
      parsed.error.issues.map((issue) => ({
        field: issue.path.join(".") || "$",
        message: issue.message,
      })),
    );
  }

  try {
    const { employeeId } = await context.params;
    const detail = await getEmployeeExcuseBalance(
      await getDatabase(),
      employeeId,
      parsed.data.month,
    );
    if (!detail) {
      return authErrorResponse(
        404,
        "EMPLOYEE_NOT_FOUND",
        "The employee excuse balance was not found",
      );
    }
    return privateJsonResponse({ data: { detail } });
  } catch (error) {
    logServerError("excuse_balance.employee_detail_failed", error);
    return authErrorResponse(
      500,
      "EXCUSE_BALANCE_DETAIL_FAILED",
      "The excuse balance could not be loaded",
    );
  }
}
