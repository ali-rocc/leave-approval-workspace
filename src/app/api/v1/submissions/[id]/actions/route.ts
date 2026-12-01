import { z } from "zod";
import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import { getDatabase } from "@/lib/database/client";
import { actOnSubmission, IntakeError } from "@/lib/database/intake-repository";
import { submissionActionSchema } from "@/lib/domain/intake";
import {
  intakeErrorResponse,
  intakeJson,
} from "@/lib/integrations/intake-handler";
import { wakeNotificationDelivery } from "@/lib/integrations/notification-webhook";

export const runtime = "nodejs";
export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const session = await requireApiSession(request, ["hr_manager", "director"]);
  if (session instanceof Response) return session;
  try {
    if (!validateMutationOrigin(request))
      throw new IntakeError(
        403,
        "INVALID_ORIGIN",
        "Same-origin request required",
      );
    const id = z.uuid().parse((await context.params).id);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new IntakeError(400, "INVALID_JSON", "Body must be valid JSON");
    }
    const input = submissionActionSchema.parse(body);
    const data = await actOnSubmission(
      await getDatabase(),
      session.user,
      id,
      input,
    );
    await wakeNotificationDelivery();
    return intakeJson({ data });
  } catch (error) {
    return intakeErrorResponse(error);
  }
}
