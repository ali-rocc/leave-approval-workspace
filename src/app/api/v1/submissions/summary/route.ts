import { requireApiSession } from "@/lib/auth/server";
import { getDatabase } from "@/lib/database/client";
import { submissionSummary } from "@/lib/database/intake-repository";
import {
  intakeErrorResponse,
  intakeJson,
} from "@/lib/integrations/intake-handler";

export const runtime = "nodejs";
export async function GET(request: Request) {
  const session = await requireApiSession(request, ["hr_manager", "director"]);
  if (session instanceof Response) return session;
  try {
    return intakeJson({
      data: await submissionSummary(await getDatabase(), session.user),
    });
  } catch (error) {
    return intakeErrorResponse(error);
  }
}
