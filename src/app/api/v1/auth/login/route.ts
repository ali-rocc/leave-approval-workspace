import {
  authErrorResponse,
  privateJsonResponse,
  setSessionCookie,
} from "@/lib/auth/http";
import { validateMutationOrigin } from "@/lib/auth/origin";
import { signIn } from "@/lib/auth/service";
import { getDatabase } from "@/lib/database/client";
import { loginRequestSchema } from "@/lib/domain/auth";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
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

  const parsed = loginRequestSchema.safeParse(body);
  if (!parsed.success) {
    return authErrorResponse(
      422,
      "VALIDATION_FAILED",
      "Sign-in details are invalid",
      parsed.error.issues.map((issue) => ({
        field: issue.path.join(".") || "$",
        message: issue.message,
      })),
    );
  }

  const result = await signIn(
    await getDatabase(),
    parsed.data.email,
    parsed.data.password,
  );
  if (result.kind === "invalid") {
    return authErrorResponse(
      401,
      "INVALID_CREDENTIALS",
      "Email or password is incorrect",
    );
  }
  if (result.kind === "throttled") {
    const response = authErrorResponse(
      429,
      "LOGIN_THROTTLED",
      "Sign-in is temporarily unavailable. Try again later",
    );
    response.headers.set("Retry-After", String(result.retryAfterSeconds));
    return response;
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
