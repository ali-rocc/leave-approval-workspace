import { authErrorResponse } from "@/lib/auth/http";

export const runtime = "nodejs";

export async function POST(): Promise<Response> {
  return authErrorResponse(
    403,
    "EMAIL_CHANGE_DISABLED",
    "Changing the sign-in email is disabled",
  );
}
