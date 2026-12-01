function firstHeaderValue(value: string | null): string | null {
  const first = value?.split(",", 1)[0]?.trim();
  return first || null;
}

export function validateMutationOrigin(request: Request): boolean {
  const originHeader = request.headers.get("origin");
  if (!originHeader || originHeader === "null") {
    return false;
  }

  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin") {
    return false;
  }

  try {
    const requestUrl = new URL(request.url);
    const forwardedHost = firstHeaderValue(
      request.headers.get("x-forwarded-host"),
    );
    const forwardedProtocol = firstHeaderValue(
      request.headers.get("x-forwarded-proto"),
    );
    const host =
      forwardedHost ?? request.headers.get("host")?.trim() ?? requestUrl.host;
    const protocol = forwardedProtocol ?? requestUrl.protocol.replace(":", "");
    const expectedOrigin = new URL(`${protocol}://${host}`).origin;
    return new URL(originHeader).origin === expectedOrigin;
  } catch {
    return false;
  }
}
