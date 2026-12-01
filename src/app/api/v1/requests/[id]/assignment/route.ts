import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import { assignApprovalRequest } from "@/lib/database/approval-repository";
import { getDatabase } from "@/lib/database/client";
import { requestAssignmentInputSchema } from "@/lib/domain/approval";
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

export async function PATCH(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const session = await requireApiSession(request, ["director"]);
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
  const parsed = requestAssignmentInputSchema.safeParse(body);
  if (!parsed.success) {
    return json(
      {
        error: {
          code: "VALIDATION_FAILED",
          message: "Assignment is invalid",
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
  const result = await assignApprovalRequest(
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
  if (result.kind === "invalid") {
    return json(
      { error: { code: "INVALID_ASSIGNMENT", message: result.message } },
      422,
    );
  }
  if (result.kind !== "ok") {
    return json(
      { error: { code: "INVALID_ASSIGNMENT", message: "Assignment failed" } },
      422,
    );
  }
  await wakeNotificationDelivery();
  return json({ data: { request: result.request } }, 200);
}
