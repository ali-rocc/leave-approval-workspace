const returnPathOrigin = "https://leave-calendar.invalid";
const maximumReturnPathLength = 2_048;

export function safeReturnPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const candidate = value.trim();
  let decodedCandidate: string;
  try {
    decodedCandidate = decodeURIComponent(candidate);
  } catch {
    return null;
  }
  if (
    candidate.length === 0 ||
    candidate.length > maximumReturnPathLength ||
    !candidate.startsWith("/") ||
    candidate.startsWith("//") ||
    candidate.includes("\\") ||
    decodedCandidate.startsWith("//") ||
    decodedCandidate.includes("\\") ||
    /[\u0000-\u001f\u007f]/u.test(decodedCandidate) ||
    /[\u0000-\u001f\u007f]/u.test(candidate)
  ) {
    return null;
  }

  try {
    const parsed = new URL(candidate, returnPathOrigin);
    if (parsed.origin !== returnPathOrigin || parsed.pathname === "/login") {
      return null;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
}

export function loginPathFor(nextPath: string | null): string {
  return nextPath ? `/login?next=${encodeURIComponent(nextPath)}` : "/login";
}

export function changePasswordPathFor(nextPath: string | null): string {
  return nextPath
    ? `/change-password?next=${encodeURIComponent(nextPath)}`
    : "/change-password";
}
