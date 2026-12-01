import { LoginClient } from "@/app/login/login-client";
import { changePasswordPathFor, safeReturnPath } from "@/lib/auth/return-path";
import { getCurrentSession } from "@/lib/auth/server";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{
    next?: string | string[];
    emailChanged?: string | string[];
  }>;
}) {
  const resolvedSearchParams = await searchParams;
  const nextPath = safeReturnPath(resolvedSearchParams.next);
  const emailChangedValue = Array.isArray(resolvedSearchParams.emailChanged)
    ? resolvedSearchParams.emailChanged[0]
    : resolvedSearchParams.emailChanged;
  const session = await getCurrentSession();
  if (session) {
    redirect(
      session.user.mustChangePassword
        ? changePasswordPathFor(nextPath)
        : (nextPath ?? "/"),
    );
  }
  return (
    <LoginClient emailChanged={emailChangedValue === "1"} nextPath={nextPath} />
  );
}
