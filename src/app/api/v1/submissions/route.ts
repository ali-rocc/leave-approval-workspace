import { requireApiSession } from "@/lib/auth/server";
import { getDatabase } from "@/lib/database/client";
import { listSubmissions } from "@/lib/database/intake-repository";
import { submissionQuerySchema } from "@/lib/domain/intake";
import {
  intakeErrorResponse,
  intakeJson,
} from "@/lib/integrations/intake-handler";

export const runtime = "nodejs";
export async function GET(request: Request) {
  const session = await requireApiSession(request, ["hr_manager", "director"]);
  if (session instanceof Response) return session;
  try {
    const query = submissionQuerySchema.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    return intakeJson({
      data: await listSubmissions(await getDatabase(), session.user, query),
    });
  } catch (error) {
    return intakeErrorResponse(error);
  }
}
