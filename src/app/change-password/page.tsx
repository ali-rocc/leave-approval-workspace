import { ChangePasswordClient } from "@/app/change-password/change-password-client";
import { loginPathFor, safeReturnPath } from "@/lib/auth/return-path";
import { getCurrentSession } from "@/lib/auth/server";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function ChangePasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const nextPath = safeReturnPath((await searchParams).next);
  const session = await getCurrentSession();
  if (!session) {
    redirect(loginPathFor(nextPath));
  }
  if (!session.user.mustChangePassword) {
    redirect(nextPath ?? "/");
  }
  return <ChangePasswordClient nextPath={nextPath} />;
}
