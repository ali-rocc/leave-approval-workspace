import { requireApiSession } from "@/lib/auth/server";
import { getApprovalRequestDetail } from "@/lib/database/approval-repository";
import { getDatabase } from "@/lib/database/client";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const session = await requireApiSession(request, [
    "manager",
    "hr_manager",
    "director",
  ]);
  if (session instanceof Response) return session;

  const { id } = await context.params;
  const result = await getApprovalRequestDetail(
    await getDatabase(),
    session.user,
    id,
  );
  if (result.kind === "not_found") {
    return Response.json(
      { error: { code: "NOT_FOUND", message: "Request not found" } },
      { status: 404, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  if (result.kind === "forbidden") {
    return Response.json(
      { error: { code: "FORBIDDEN", message: "Access denied" } },
      { status: 403, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  return Response.json(
    { data: { request: result.request } },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
