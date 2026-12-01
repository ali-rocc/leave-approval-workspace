import { requireApiSession } from "@/lib/auth/server";
import { listApprovalRequests } from "@/lib/database/approval-repository";
import { getDatabase } from "@/lib/database/client";
import { requestListQuerySchema } from "@/lib/domain/approval";
import { isRequestQueueToolsEnabled } from "@/lib/config/request-queue-tools";

export const runtime = "nodejs";

function noStoreJson(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function GET(request: Request): Promise<Response> {
  const session = await requireApiSession(request, [
    "manager",
    "hr_manager",
    "director",
  ]);
  if (session instanceof Response) return session;

  const parameters = new URL(request.url).searchParams;
  const assignedRaw = parameters.get("assignedToMe");
  const parsed = requestListQuerySchema.safeParse({
    assignedToMe:
      assignedRaw === null || assignedRaw === "false"
        ? false
        : assignedRaw === "true"
          ? true
          : assignedRaw,
    ...(parameters.has("department")
      ? { department: parameters.get("department") }
      : {}),
    ...(parameters.has("category")
      ? { category: parameters.get("category") }
      : {}),
    ...(parameters.has("decisionState")
      ? { decisionState: parameters.get("decisionState") }
      : {}),
    ...(parameters.has("employee")
      ? { employee: parameters.get("employee") }
      : {}),
    ...(parameters.has("employeeId")
      ? { employeeId: parameters.get("employeeId") }
      : {}),
    ...(parameters.has("from") ? { from: parameters.get("from") } : {}),
    ...(parameters.has("limit")
      ? { limit: Number(parameters.get("limit")) }
      : {}),
    ...(parameters.has("kind") ? { kind: parameters.get("kind") } : {}),
    ...(parameters.has("mode") ? { mode: parameters.get("mode") } : {}),
    ...(parameters.has("offset")
      ? { offset: Number(parameters.get("offset")) }
      : {}),
    ...(parameters.has("status") ? { status: parameters.get("status") } : {}),
    ...(parameters.has("source") ? { source: parameters.get("source") } : {}),
    ...(parameters.has("to") ? { to: parameters.get("to") } : {}),
    ...(parameters.has("view") ? { view: parameters.get("view") } : {}),
  });
  if (!parsed.success) {
    return noStoreJson(
      {
        error: {
          code: "VALIDATION_FAILED",
          message: "Request filters are invalid",
          details: parsed.error.issues.map((issue) => ({
            field: issue.path.join(".") || "$",
            message: issue.message,
          })),
        },
      },
      422,
    );
  }

  if (parsed.data.view === "review_later" && !isRequestQueueToolsEnabled()) {
    return noStoreJson(
      {
        error: {
          code: "FEATURE_DISABLED",
          message: "Review groups are only enabled in the test app.",
        },
      },
      403,
    );
  }
  const result = await listApprovalRequests(
    await getDatabase(),
    session.user,
    parsed.data,
  );
  if (result.kind === "forbidden") {
    return noStoreJson(
      { error: { code: "FORBIDDEN", message: "Access denied" } },
      403,
    );
  }
  return noStoreJson({
    data: {
      requests: result.requests,
      summary: result.summary,
      total: result.total,
    },
  });
}
