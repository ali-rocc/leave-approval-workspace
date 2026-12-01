import { NextRequest, NextResponse } from "next/server";

import { isAllowedAppBaseUrl } from "@/lib/config/app-base-url";

/**
 * Keep browser sessions on one production origin. This prevents users from
 * signing in on a generated Vercel hostname and then opening an emailed link
 * on the custom domain, where that host-only session cookie would not exist.
 * API integrations are excluded and must be configured with the canonical URL.
 */
export function proxy(request: NextRequest): NextResponse {
  if (process.env.NODE_ENV !== "production") {
    return NextResponse.next();
  }

  const configuredOrigin = process.env.APP_BASE_URL?.trim();
  if (
    !configuredOrigin ||
    !isAllowedAppBaseUrl(configuredOrigin, process.env.NODE_ENV)
  ) {
    return NextResponse.next();
  }

  const canonical = new URL(configuredOrigin);
  if (request.nextUrl.origin === canonical.origin) {
    return NextResponse.next();
  }

  const destination = new URL(
    `${request.nextUrl.pathname}${request.nextUrl.search}`,
    canonical,
  );
  return NextResponse.redirect(destination, 308);
}

export const config = {
  matcher: [
    "/((?!api(?:/|$)|_next/static|_next/image|favicon.ico|robots.txt).*)",
  ],
};
