import { authErrorResponse, privateJsonResponse } from "@/lib/auth/http";
import { requireApiSession } from "@/lib/auth/server";
import { listAnnualLeaveBalances } from "@/lib/database/annual-leave-repository";
import { getDatabase } from "@/lib/database/client";
import { annualLeaveBalanceQuerySchema } from "@/lib/domain/annual-leave";
import { logServerError } from "@/lib/observability/server-error";

export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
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
    const balances = await listAnnualLeaveBalances(
      await getDatabase(),
      parsed.data,
    );
    return privateJsonResponse({
      data: { balances, year: parsed.data.year },
    });
  } catch (error) {
    logServerError("annual_leave.balances_list_failed", error);
    return authErrorResponse(
      500,
      "ANNUAL_LEAVE_LIST_FAILED",
      "Annual leave balances could not be loaded",
    );
  }
}
