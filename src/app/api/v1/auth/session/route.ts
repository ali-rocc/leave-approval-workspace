import { authErrorResponse, privateJsonResponse } from "@/lib/auth/http";
import { getSessionForRequest } from "@/lib/auth/server";

export const runtime = "nodejs";

export async function GET(request: Request): Promise<Response> {
  const session = await getSessionForRequest(request);
  if (!session) {
    return authErrorResponse(
      401,
      "AUTHENTICATION_REQUIRED",
      "A valid session is required",
    );
  }

  return privateJsonResponse({ data: { session } });
}
