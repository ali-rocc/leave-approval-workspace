import { authErrorResponse, privateJsonResponse } from "@/lib/auth/http";
import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import {
  getCalendarSettings,
  updateCalendarSettings,
} from "@/lib/database/calendar-repository";
import { getDatabase } from "@/lib/database/client";
import { calendarSettingsUpdateSchema } from "@/lib/domain/calendar";
import { LeaveCategoryError } from "@/lib/domain/leave-category";
import { logServerError } from "@/lib/observability/server-error";

export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const session = await requireApiSession(request, ["director"]);
  if (session instanceof Response) {
    return session;
  }
  return privateJsonResponse({
    data: await getCalendarSettings(await getDatabase()),
  });
}

export async function PATCH(request: Request): Promise<Response> {
  const session = await requireApiSession(request, ["director"]);
  if (session instanceof Response) {
    return session;
  }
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
    return privateJsonResponse(
      { error: { code: "INVALID_JSON", message: "Body must be valid JSON" } },
      { status: 400 },
    );
  }

  const parsed = calendarSettingsUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return privateJsonResponse(
      {
        error: {
          code: "VALIDATION_FAILED",
          message:
            parsed.error.issues[0]?.message ?? "Calendar settings are invalid",
          details: parsed.error.issues.map((issue) => ({
            field: issue.path.join(".") || "$",
            message: issue.message,
          })),
        },
      },
      { status: 422 },
    );
  }

  try {
    return privateJsonResponse({
      data: await updateCalendarSettings(await getDatabase(), parsed.data),
    });
  } catch (error) {
    if (error instanceof LeaveCategoryError)
      return authErrorResponse(422, error.code, error.message);
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "23505"
    )
      return authErrorResponse(
        409,
        "CATEGORY_EXISTS",
        "A category with this name already exists. Choose a different name.",
      );
    logServerError("calendar_settings.update_failed", error);
    return privateJsonResponse(
      {
        error: {
          code: "SETTINGS_UPDATE_FAILED",
          message: "Calendar settings could not be saved",
        },
      },
      { status: 500 },
    );
  }
}
