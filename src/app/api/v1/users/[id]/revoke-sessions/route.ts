import {
  authErrorResponse,
  clearSessionCookie,
  privateJsonResponse,
} from "@/lib/auth/http";
import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import {
  getUserById,
  revokeUserSessions,
} from "@/lib/database/auth-repository";
import { getDatabase } from "@/lib/database/client";

export const runtime = "nodejs";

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

  const { id } = await context.params;
  const database = await getDatabase();
  if (!(await getUserById(database, id))) {
    return authErrorResponse(404, "USER_NOT_FOUND", "User was not found");
  }
  const revokedSessions = await revokeUserSessions(database, id);
  const revokedCurrentSession = id === session.user.id;
  const response = privateJsonResponse({
    data: { revokedCurrentSession, revokedSessions },
  });
  if (revokedCurrentSession) clearSessionCookie(response);
  return response;
}
