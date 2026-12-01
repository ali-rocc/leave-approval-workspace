import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import { isRequestQueueToolsEnabled } from "@/lib/config/request-queue-tools";
import { getDatabase } from "@/lib/database/client";
import { changeRequestReviewGroup } from "@/lib/database/request-review-repository";
import { requestReviewInputSchema } from "@/lib/domain/request-review";

export const runtime = "nodejs";
const json = (body: unknown, status = 200) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await requireApiSession(request, ["director"]);
  if (session instanceof Response) return session;
  if (!isRequestQueueToolsEnabled())
    return json(
      {
        error: {
          code: "FEATURE_DISABLED",
          message: "Review groups are only enabled in the test app.",
        },
      },
      403,
    );
  if (!validateMutationOrigin(request))
    return json(
      {
        error: { code: "INVALID_ORIGIN", message: "Request origin is invalid" },
      },
      403,
    );
  const parsed = requestReviewInputSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success)
    return json(
      {
        error: {
          code: "VALIDATION_FAILED",
          message: "Choose a review action and the current request version.",
        },
      },
      422,
    );
  const { id } = await context.params;
  const result = await changeRequestReviewGroup(
    await getDatabase(),
    session.user,
    id,
    parsed.data,
  );
  if (result.kind === "ok") return json({ data: result });
  if (result.kind === "conflict")
    return json(
      {
        error: {
          code: "VERSION_CONFLICT",
          message: "The request changed; refresh and try again.",
        },
      },
      409,
    );
  if (result.kind === "not_found")
    return json(
      { error: { code: "NOT_FOUND", message: "Request not found" } },
      404,
    );
  if (result.kind === "forbidden")
    return json(
      { error: { code: "FORBIDDEN", message: "Access denied" } },
      403,
    );
  return json(
    { error: { code: "INVALID_ACTION", message: result.message } },
    422,
  );
}
