import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import { performApprovalAction } from "@/lib/database/approval-repository";
import { getDatabase } from "@/lib/database/client";
import { approvalActionInputSchema } from "@/lib/domain/approval";
import { wakeNotificationDelivery } from "@/lib/integrations/notification-webhook";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

function json(body: unknown, status: number): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const session = await requireApiSession(request, [
    "manager",
    "hr_manager",
    "director",
  ]);
  if (session instanceof Response) return session;
  if (!validateMutationOrigin(request)) {
    return json(
      {
        error: { code: "INVALID_ORIGIN", message: "Request origin is invalid" },
      },
      403,
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(
      { error: { code: "INVALID_JSON", message: "Body must be valid JSON" } },
      400,
    );
  }
  const parsed = approvalActionInputSchema.safeParse(body);
  if (!parsed.success) {
    return json(
      {
        error: {
          code: "VALIDATION_FAILED",
          message: "Approval action is invalid",
          details: parsed.error.issues.map((issue) => ({
            field: issue.path.join(".") || "$",
            message: issue.message,
          })),
        },
      },
      422,
    );
  }

  const { id } = await context.params;
  const result = await performApprovalAction(
    await getDatabase(),
    session.user,
    id,
    parsed.data,
  );
  if (result.kind === "not_found") {
    return json(
      { error: { code: "NOT_FOUND", message: "Request not found" } },
      404,
    );
  }
  if (result.kind === "forbidden") {
    return json(
      { error: { code: "FORBIDDEN", message: "Access denied" } },
      403,
    );
  }
  if (result.kind === "conflict") {
    return json(
      {
        error: {
          code: "VERSION_CONFLICT",
          message: "The request changed; refresh and try again",
        },
      },
      409,
    );
  }
  if (result.kind === "insufficient_annual_leave") {
    return json(
      {
        error: {
          code: "INSUFFICIENT_ANNUAL_LEAVE",
          message:
            result.message ??
            "The employee does not have enough annual leave for this approval",
          details: result.balances,
        },
      },
      422,
    );
  }
  if (result.kind === "insufficient_excuse_balance") {
    return json(
      {
        error: {
          code: "INSUFFICIENT_EXCUSE_BALANCE",
          message:
            "The employee does not have enough monthly excuse time for this approval",
          details: result.balance,
        },
      },
      422,
    );
  }
  if (result.kind === "excuse_employee_required") {
    return json(
      {
        error: {
          code: "EXCUSE_EMPLOYEE_REQUIRED",
          message:
            "Link this excuse request to a roster employee before approving it",
        },
      },
      422,
    );
  }
  if (result.kind === "annual_leave_employee_required") {
    return json(
      {
        error: {
          code: "ANNUAL_LEAVE_EMPLOYEE_REQUIRED",
          message:
            "Link this annual request to a roster employee before approving it",
        },
      },
      422,
    );
  }
  if (result.kind === "annual_schedule_required") {
    return json(
      {
        error: {
          code: "ANNUAL_LEAVE_SCHEDULE_REQUIRED",
          message:
            "Configure the doctor's attendance schedule and submit a new annual request; a legacy request without a date snapshot cannot be approved",
        },
      },
      422,
    );
  }
  if (result.kind === "annual_leave_overlap") {
    return json(
      {
        error: {
          code: "ANNUAL_LEAVE_OVERLAP",
          message:
            "One or more annual-leave dates are already charged by another approved request",
          details: result.dates.map((date) => ({ date })),
        },
      },
      409,
    );
  }
  if (result.kind === "invalid") {
    return json(
      { error: { code: "INVALID_ACTION", message: result.message } },
      422,
    );
  }
  await wakeNotificationDelivery();
  return json({ data: { request: result.request } }, 200);
}
