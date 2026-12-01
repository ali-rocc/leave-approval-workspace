import { authErrorResponse, privateJsonResponse } from "@/lib/auth/http";
import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import { adjustAnnualLeaveBalance } from "@/lib/database/annual-leave-repository";
import { getDatabase } from "@/lib/database/client";
import { annualLeaveAdjustmentInputSchema } from "@/lib/domain/annual-leave";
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

  const parsed = annualLeaveAdjustmentInputSchema.safeParse(body);
  if (!parsed.success) {
    return authErrorResponse(
      422,
      "VALIDATION_FAILED",
      "The annual leave adjustment is invalid",
      parsed.error.issues.map((issue) => ({
        field: issue.path.join(".") || "$",
        message: issue.message,
      })),
    );
  }

  try {
    const { employeeId } = await context.params;
    const result = await adjustAnnualLeaveBalance(
      await getDatabase(),
      session.user.id,
      employeeId,
      parsed.data,
    );
    if (result.kind === "not_found") {
      return authErrorResponse(
        404,
        "EMPLOYEE_NOT_FOUND",
        "The employee annual leave balance was not found",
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
        "INSUFFICIENT_ANNUAL_LEAVE",
        `This adjustment would reduce the available balance below zero (${result.availableDays} days available).`,
      );
    }
    return privateJsonResponse({ data: { detail: result.detail } });
  } catch (error) {
    logServerError("annual_leave.adjustment_failed", error);
    return authErrorResponse(
      500,
      "ANNUAL_LEAVE_ADJUSTMENT_FAILED",
      "The annual leave adjustment could not be saved",
    );
  }
}
