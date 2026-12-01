import { z } from "zod";

import { authErrorResponse, privateJsonResponse } from "@/lib/auth/http";
import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import {
  resetLocalUserPassword,
  UserManagementError,
} from "@/lib/database/auth-repository";
import { getDatabase } from "@/lib/database/client";
import { passwordSchema } from "@/lib/domain/auth";
import { logServerError } from "@/lib/observability/server-error";

export const runtime = "nodejs";

const resetPasswordSchema = z.strictObject({ password: passwordSchema });

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(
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
  const parsed = resetPasswordSchema.safeParse(body);
  if (!parsed.success) {
    return authErrorResponse(
      422,
      "VALIDATION_FAILED",
      "The temporary password is invalid",
      parsed.error.issues.map((issue) => ({
        field: issue.path.join(".") || "$",
        message: issue.message,
      })),
    );
  }

  try {
    const { id } = await context.params;
    const user = await resetLocalUserPassword(
      await getDatabase(),
      id,
      parsed.data.password,
    );
    return privateJsonResponse({ data: { user } });
  } catch (error) {
    if (
      error instanceof UserManagementError &&
      error.code === "user_not_found"
    ) {
      return authErrorResponse(404, "USER_NOT_FOUND", error.message);
    }
    logServerError("user.password_reset_failed", error);
    return authErrorResponse(
      500,
      "PASSWORD_RESET_FAILED",
      "The password could not be reset",
    );
  }
}
