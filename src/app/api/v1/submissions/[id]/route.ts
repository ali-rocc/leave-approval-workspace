import { z } from "zod";
import { requireApiSession } from "@/lib/auth/server";
import { getDatabase } from "@/lib/database/client";
import { getSubmissionDetail } from "@/lib/database/intake-repository";
import {
  intakeErrorResponse,
  intakeJson,
} from "@/lib/integrations/intake-handler";

export const runtime = "nodejs";
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await requireApiSession(request, ["hr_manager", "director"]);
  if (session instanceof Response) return session;
  try {
    const id = z.uuid().parse((await context.params).id);
    return intakeJson({
      data: await getSubmissionDetail(await getDatabase(), session.user, id),
    });
  } catch (error) {
    return intakeErrorResponse(error);
  }
}
