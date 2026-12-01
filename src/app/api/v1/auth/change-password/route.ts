import {
  authErrorResponse,
  privateJsonResponse,
  setSessionCookie,
} from "@/lib/auth/http";
import {
  getSessionForRequest,
  validateMutationOrigin,
} from "@/lib/auth/server";
import { changeAuthenticatedPassword } from "@/lib/auth/service";
import { getDatabase } from "@/lib/database/client";
import { changePasswordRequestSchema } from "@/lib/domain/auth";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  if (!validateMutationOrigin(request)) {
    return authErrorResponse(
      403,
      "INVALID_ORIGIN",
      "The request origin is not allowed",
    );
  }

  const currentSession = await getSessionForRequest(request);
  if (!currentSession) {
    return authErrorResponse(
      401,
      "AUTHENTICATION_REQUIRED",
      "A valid session is required",
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return authErrorResponse(400, "INVALID_JSON", "Body must be valid JSON");
  }

  const parsed = changePasswordRequestSchema.safeParse(body);
  if (!parsed.success) {
    return authErrorResponse(
      422,
      "VALIDATION_FAILED",
      "Password details are invalid",
      parsed.error.issues.map((issue) => ({
        field: issue.path.join(".") || "$",
        message: issue.message,
      })),
    );
  }

  const result = await changeAuthenticatedPassword(
    await getDatabase(),
    currentSession.user.id,
    parsed.data.currentPassword,
    parsed.data.newPassword,
  );
  if (result.kind === "current_password_invalid") {
    return authErrorResponse(
      401,
      "INVALID_CREDENTIALS",
      "Current password is incorrect",
    );
  }
  if (result.kind === "user_unavailable") {
    return authErrorResponse(
      401,
      "AUTHENTICATION_REQUIRED",
      "A valid session is required",
    );
  }

  const response = privateJsonResponse({
    data: {
      session: {
        expiresAt: result.session.expiresAt,
        user: result.session.user,
      },
    },
  });
  setSessionCookie(response, result.session);
  return response;
}
