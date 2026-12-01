import { authErrorResponse, privateJsonResponse } from "@/lib/auth/http";
import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import { getDatabase } from "@/lib/database/client";
import { createExcuseBalanceAdjustment } from "@/lib/database/excuse-balance-repository";
import { excuseBalanceAdjustmentInputSchema } from "@/lib/domain/excuse-balance";
import { logServerError } from "@/lib/observability/server-error";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ employeeId: string }>;
}

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const session = await requireApiSession(request, ["director"]);
  if (session instanceof Response) return session;
  if (!validateMutationOrigin(request)) {
    return authErrorResponse(
      403,
      "INVALID_ORIGIN",
      "The request origin is not allowed",
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return authErrorResponse(400, "INVALID_JSON", "Body must be valid JSON");
  }

  const parsed = excuseBalanceAdjustmentInputSchema.safeParse(body);
  if (!parsed.success) {
    return authErrorResponse(
      422,
      "VALIDATION_FAILED",
      "The excuse balance adjustment is invalid",
      parsed.error.issues.map((issue) => ({
        field: issue.path.join(".") || "$",
        message: issue.message,
      })),
    );
  }

  try {
    const { employeeId } = await context.params;
    const result = await createExcuseBalanceAdjustment(
      await getDatabase(),
      session.user.id,
      employeeId,
      parsed.data,
    );
    if (result.kind === "not_found") {
      return authErrorResponse(
        404,
        "EMPLOYEE_NOT_FOUND",
        "The employee excuse balance was not found",
      );
    }
    if (result.kind === "conflict") {
      return authErrorResponse(
        409,
        "VERSION_CONFLICT",
        "This balance changed in another session. Refresh and try again.",
      );
    }
    if (result.kind === "insufficient_balance") {
      return authErrorResponse(
        422,
        "INSUFFICIENT_EXCUSE_BALANCE",
        `This adjustment would reduce the available balance below zero (${result.availableMinutes} minutes available).`,
      );
    }
    return privateJsonResponse({ data: { detail: result.detail } });
  } catch (error) {
    logServerError("excuse_balance.adjustment_failed", error);
    return authErrorResponse(
      500,
      "EXCUSE_BALANCE_ADJUSTMENT_FAILED",
      "The excuse balance adjustment could not be saved",
    );
  }
}
