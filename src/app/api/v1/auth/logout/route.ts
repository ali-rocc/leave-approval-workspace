import { NextResponse } from "next/server";

import { authErrorResponse, clearSessionCookie } from "@/lib/auth/http";
import { validateMutationOrigin } from "@/lib/auth/origin";
import { getSessionTokenFromRequest } from "@/lib/auth/server";
import { revokeSessionByToken } from "@/lib/database/auth-repository";
import { getDatabase } from "@/lib/database/client";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  if (!validateMutationOrigin(request)) {
    return authErrorResponse(
      403,
      "INVALID_ORIGIN",
      "The request origin is not allowed",
    );
  }

  const token = getSessionTokenFromRequest(request);
  if (token) {
    await revokeSessionByToken(await getDatabase(), token);
  }

  const response = new NextResponse(null, {
    status: 204,
    headers: {
      "Cache-Control": "private, no-store",
      Pragma: "no-cache",
    },
  });
  clearSessionCookie(response);
  return response;
}
