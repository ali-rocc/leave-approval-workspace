import { NextResponse } from "next/server";

import type { IssuedAuthSession } from "@/lib/database/auth-repository";

const useSecureCookies =
  process.env.NODE_ENV === "production" &&
  process.env.LOCAL_DOCKER_DEPLOYMENT !== "true";

export const SESSION_COOKIE_NAME = useSecureCookies
  ? "__Host-leave_calendar_session"
  : "leave_calendar_session";

const PRIVATE_RESPONSE_HEADERS = {
  "Cache-Control": "private, no-store",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
} as const;

export function privateJsonResponse(
  body: unknown,
  init: ResponseInit = {},
): NextResponse {
  const headers = new Headers(init.headers);
  for (const [name, value] of Object.entries(PRIVATE_RESPONSE_HEADERS)) {
    if (!headers.has(name)) {
      headers.set(name, value);
    }
  }
  return NextResponse.json(body, { ...init, headers });
}

export function authErrorResponse(
  status: number,
  code: string,
  message: string,
  details?: Array<{ field: string; message: string }>,
): NextResponse {
  return privateJsonResponse(
    {
      error: {
        code,
        message,
        ...(details ? { details } : {}),
      },
    },
    { status },
  );
}

export function setSessionCookie(
  response: NextResponse,
  session: IssuedAuthSession,
): void {
  const remainingSeconds = Math.max(
    0,
    Math.floor((Date.parse(session.expiresAt) - Date.now()) / 1_000),
  );
  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: session.token,
    expires: new Date(session.expiresAt),
    httpOnly: true,
    maxAge: remainingSeconds,
    path: "/",
    priority: "high",
    sameSite: "lax",
    secure: useSecureCookies,
  });
}

export function clearSessionCookie(response: NextResponse): void {
  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: "",
    expires: new Date(0),
    httpOnly: true,
    maxAge: 0,
    path: "/",
    priority: "high",
    sameSite: "lax",
    secure: useSecureCookies,
  });
}
