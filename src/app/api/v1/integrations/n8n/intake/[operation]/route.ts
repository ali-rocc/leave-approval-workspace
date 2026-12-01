import { getServerEnvironment } from "@/lib/config/env";
import { getDatabase } from "@/lib/database/client";
import {
  handleIntakeIntegration,
  intakeJson,
} from "@/lib/integrations/intake-handler";
import { wakeNotificationDelivery } from "@/lib/integrations/notification-webhook";

export const runtime = "nodejs";
export async function POST(
  request: Request,
  context: { params: Promise<{ operation: string }> },
) {
  const { operation } = await context.params;
  if (
    operation !== "submissions" &&
    operation !== "checkpoint" &&
    operation !== "process"
  )
    return intakeJson(
      { error: { code: "NOT_FOUND", message: "Unknown intake operation" } },
      404,
    );
  const response = await handleIntakeIntegration(request, operation, {
    secret: getServerEnvironment().N8N_INGESTION_SECRET,
    databaseProvider: getDatabase,
  });
  if (response.ok && operation !== "checkpoint")
    await wakeNotificationDelivery();
  return response;
}
