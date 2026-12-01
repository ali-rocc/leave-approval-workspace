import "server-only";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { authErrorResponse, SESSION_COOKIE_NAME } from "@/lib/auth/http";
import {
  changePasswordPathFor,
  loginPathFor,
  safeReturnPath,
} from "@/lib/auth/return-path";
import { getSessionByToken } from "@/lib/database/auth-repository";
import { getDatabase } from "@/lib/database/client";
import type { AuthSession, UserRole } from "@/lib/domain/auth";

export { validateMutationOrigin } from "@/lib/auth/origin";
export type { AuthSession, AuthUser, UserRole } from "@/lib/domain/auth";

function readCookieValue(
  cookieHeader: string | null,
  name: string,
): string | null {
  for (const part of cookieHeader?.split(";") ?? []) {
    const separatorIndex = part.indexOf("=");
    if (separatorIndex < 0) {
      continue;
    }
    if (part.slice(0, separatorIndex).trim() !== name) {
      continue;
    }

    try {
      const value = decodeURIComponent(part.slice(separatorIndex + 1).trim());
      return value.length <= 512 ? value : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function getSessionTokenFromRequest(request: Request): string | null {
  return readCookieValue(request.headers.get("cookie"), SESSION_COOKIE_NAME);
}

export async function getSessionForRequest(
  request: Request,
): Promise<AuthSession | null> {
  const token = getSessionTokenFromRequest(request);
  return token ? await getSessionByToken(await getDatabase(), token) : null;
}

export async function getCurrentSession(): Promise<AuthSession | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  return token ? await getSessionByToken(await getDatabase(), token) : null;
}

export async function requirePageSession(
  allowedRoles?: readonly UserRole[],
  returnPath?: string,
): Promise<AuthSession> {
  const safeNextPath = safeReturnPath(returnPath);
  const session = await getCurrentSession();
  if (!session) {
    redirect(loginPathFor(safeNextPath));
  }
  if (session.user.mustChangePassword) {
    redirect(changePasswordPathFor(safeNextPath));
  }
  if (allowedRoles && !allowedRoles.includes(session.user.role)) {
    redirect("/");
  }
  return session;
}

export async function requireApiSession(
  request: Request,
  allowedRoles?: readonly UserRole[],
): Promise<AuthSession | Response> {
  const session = await getSessionForRequest(request);
  if (!session) {
    return authErrorResponse(
      401,
      "AUTHENTICATION_REQUIRED",
      "A valid session is required",
    );
  }
  if (session.user.mustChangePassword) {
    return authErrorResponse(
      403,
      "PASSWORD_CHANGE_REQUIRED",
      "Password change is required before continuing",
    );
  }
  if (allowedRoles && !allowedRoles.includes(session.user.role)) {
    return authErrorResponse(
      403,
      "ACCESS_DENIED",
      "You do not have access to this resource",
    );
  }
  return session;
}
