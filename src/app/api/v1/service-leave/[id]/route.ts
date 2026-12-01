import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import { isServiceLeaveEnabled } from "@/lib/config/service-leave";
import { getPostgresClient } from "@/lib/database/postgres";
import {
  changeServiceLeave,
  serviceDetail,
  ServiceLeaveError,
} from "@/lib/database/service-leave-repository";
import { serviceCommandSchema } from "@/lib/domain/service-leave";
import { privateJsonResponse } from "@/lib/auth/http";
import { logServerError } from "@/lib/observability/server-error";
export const runtime = "nodejs";
type Context = { params: Promise<{ id: string }> };
const failure = (message: string, status = 422) =>
  Response.json(
    { error: { message } },
    { status, headers: { "Cache-Control": "private, no-store" } },
  );
export async function GET(request: Request, context: Context) {
  const session = await requireApiSession(request, [
    "director",
    "hr_manager",
    "manager",
    "viewer",
  ]);
  if (session instanceof Response) return session;
  if (!isServiceLeaveEnabled()) return failure("Feature disabled", 403);
  try {
    return privateJsonResponse({
      data: await serviceDetail(
        await getPostgresClient(),
        (await context.params).id,
      ),
    });
  } catch (error) {
    if (error instanceof ServiceLeaveError) return failure(error.message, 404);
    logServerError("service_leave.read_failed", error);
    return failure("Could not load employment details", 500);
  }
}
export async function POST(request: Request, context: Context) {
  const session = await requireApiSession(request, ["director", "hr_manager"]);
  if (session instanceof Response) return session;
  if (!isServiceLeaveEnabled()) return failure("Feature disabled", 403);
  if (!validateMutationOrigin(request))
    return failure("Invalid request origin", 403);
  const parsed = serviceCommandSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success)
    return failure(parsed.error.issues.map((i) => i.message).join(". "));
  try {
    return privateJsonResponse({
      data: await changeServiceLeave(
        await getPostgresClient(),
        (await context.params).id,
        session.user,
        parsed.data,
      ),
    });
  } catch (error) {
    if (error instanceof ServiceLeaveError) return failure(error.message);
    logServerError("service_leave.write_failed", error);
    return failure(
      "Could not save employment details. No changes were committed.",
      500,
    );
  }
}
