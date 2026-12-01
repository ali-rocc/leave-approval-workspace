import { ZodError } from "zod";

import {
  authErrorResponse,
  clearSessionCookie,
  privateJsonResponse,
} from "@/lib/auth/http";
import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import {
  updateLocalUser,
  UserManagementError,
} from "@/lib/database/auth-repository";
import { getDatabase } from "@/lib/database/client";
import { updateUserInputSchema } from "@/lib/domain/auth";
import { wakeNotificationDelivery } from "@/lib/integrations/notification-webhook";
import { logServerError } from "@/lib/observability/server-error";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(
  request: Request,
  context: RouteContext,
): Promise<Response> {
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
    return authErrorResponse(400, "INVALID_JSON", "Body must be valid JSON");
  }

  try {
    const { id } = await context.params;
    const input = updateUserInputSchema.parse(body);
    const user = await updateLocalUser(
      await getDatabase(),
      id,
      input,
      undefined,
      session.user.id,
    );
    if (input.isActive !== undefined || input.role !== undefined) {
      await wakeNotificationDelivery();
    }
    const response = privateJsonResponse({ data: { user } });
    if (
      id === session.user.id &&
      (!user.isActive || user.role !== session.user.role)
    ) {
      clearSessionCookie(response);
    }
    return response;
  } catch (error) {
    if (error instanceof ZodError) {
      return authErrorResponse(
        422,
        "VALIDATION_FAILED",
        "Account changes are invalid",
        error.issues.map((issue) => ({
          field: issue.path.join(".") || "$",
          message: issue.message,
        })),
      );
    }
    if (error instanceof UserManagementError) {
      if (error.code === "user_not_found") {
        return authErrorResponse(404, "USER_NOT_FOUND", error.message);
      }
      if (error.code === "email_exists") {
        return authErrorResponse(409, "EMAIL_EXISTS", error.message);
      }
      if (error.code === "last_active_director") {
        return authErrorResponse(409, "LAST_ACTIVE_DIRECTOR", error.message);
      }
      if (error.code === "manager_has_departments") {
        return authErrorResponse(409, "MANAGER_HAS_DEPARTMENTS", error.message);
      }
    }
    logServerError("user.update_failed", error);
    return authErrorResponse(
      500,
      "USER_UPDATE_FAILED",
      "The account could not be updated",
    );
  }
}
