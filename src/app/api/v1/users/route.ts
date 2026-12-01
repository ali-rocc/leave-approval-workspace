import { ZodError } from "zod";

import { authErrorResponse, privateJsonResponse } from "@/lib/auth/http";
import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import {
  createLocalUser,
  listUsers,
  UserManagementError,
} from "@/lib/database/auth-repository";
import { getDatabase } from "@/lib/database/client";
import { createUserInputSchema } from "@/lib/domain/auth";
import {
  DisposableEmailAddressError,
  EmailDomainValidationUnavailableError,
} from "@/lib/auth/account-email";
import { logServerError } from "@/lib/observability/server-error";
import { wakeNotificationDelivery } from "@/lib/integrations/notification-webhook";

export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const session = await requireApiSession(request, ["director"]);
  if (session instanceof Response) {
    return session;
  }

  return privateJsonResponse({
    data: { users: await listUsers(await getDatabase()) },
  });
}

export async function POST(request: Request): Promise<Response> {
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
    const input = createUserInputSchema.parse(body);
    const user = await createLocalUser(await getDatabase(), input);
    if (user.role === "hr_manager") {
      // Creating the first/next HR reviewer may make already-waiting jobs
      // actionable. The durable outbox remains authoritative if this
      // best-effort wake-up cannot reach n8n.
      await wakeNotificationDelivery();
    }
    return privateJsonResponse({ data: { user } }, { status: 201 });
  } catch (error) {
    if (error instanceof ZodError) {
      return authErrorResponse(
        422,
        "VALIDATION_FAILED",
        "Account details are invalid",
        error.issues.map((issue) => ({
          field: issue.path.join(".") || "$",
          message: issue.message,
        })),
      );
    }
    if (error instanceof UserManagementError && error.code === "email_exists") {
      return authErrorResponse(409, "EMAIL_EXISTS", error.message);
    }
    if (error instanceof DisposableEmailAddressError) {
      return authErrorResponse(422, "DISPOSABLE_EMAIL", error.message);
    }
    if (error instanceof EmailDomainValidationUnavailableError) {
      return authErrorResponse(
        503,
        "EMAIL_VALIDATION_UNAVAILABLE",
        "Email-domain validation is temporarily unavailable",
      );
    }
    logServerError("user.creation_failed", error);
    return authErrorResponse(
      500,
      "USER_CREATE_FAILED",
      "The account could not be created",
    );
  }
}
