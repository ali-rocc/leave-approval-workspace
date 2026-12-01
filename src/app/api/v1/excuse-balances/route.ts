import { authErrorResponse, privateJsonResponse } from "@/lib/auth/http";
import { requireApiSession } from "@/lib/auth/server";
import { getDatabase } from "@/lib/database/client";
import { getExcuseBalanceSummary } from "@/lib/database/excuse-balance-repository";
import { excuseBalanceQuerySchema } from "@/lib/domain/excuse-balance";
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
    const balances = await getExcuseBalanceSummary(
      await getDatabase(),
      parsed.data,
    );
    return privateJsonResponse({
      data: { balances, month: parsed.data.month },
    });
  } catch (error) {
    logServerError("excuse_balance.list_failed", error);
    return authErrorResponse(
      500,
      "EXCUSE_BALANCE_LIST_FAILED",
      "Excuse balances could not be loaded",
    );
  }
}
