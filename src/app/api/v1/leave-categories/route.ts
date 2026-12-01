import { authErrorResponse, privateJsonResponse } from "@/lib/auth/http";
import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import { getDatabase } from "@/lib/database/client";
import { createLeaveCategory } from "@/lib/database/leave-category-repository";
import {
  createLeaveCategorySchema,
  LeaveCategoryError,
} from "@/lib/domain/leave-category";
import { logServerError } from "@/lib/observability/server-error";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const session = await requireApiSession(request, ["director"]);
  if (session instanceof Response) return session;
  if (!validateMutationOrigin(request))
    return authErrorResponse(
      403,
      "INVALID_ORIGIN",
      "The request origin is not allowed",
    );
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return authErrorResponse(400, "INVALID_JSON", "Body must be valid JSON");
  }
  const parsed = createLeaveCategorySchema.safeParse(body);
  if (!parsed.success)
    return authErrorResponse(
      422,
      "VALIDATION_FAILED",
      "Check the category name, color, and planning limits.",
      parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        message: issue.message,
      })),
    );
  try {
    const category = await createLeaveCategory(
      await getDatabase(),
      parsed.data,
    );
    return privateJsonResponse({ data: { category } }, { status: 201 });
  } catch (error) {
    if (error instanceof LeaveCategoryError)
      return authErrorResponse(409, error.code, error.message);
    logServerError("leave_category.create_failed", error);
    return authErrorResponse(
      500,
      "CATEGORY_CREATE_FAILED",
      "The category could not be created.",
    );
  }
}
