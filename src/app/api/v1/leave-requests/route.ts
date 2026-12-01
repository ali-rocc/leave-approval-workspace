import { getServerEnvironment } from "@/lib/config/env";
import { getDatabase } from "@/lib/database/client";
import { handleLeaveRequestIngestion } from "@/lib/integrations/leave-request-handler";
import { wakeNotificationDelivery } from "@/lib/integrations/notification-webhook";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const response = await handleLeaveRequestIngestion(request, {
    databaseProvider: getDatabase,
    secret: getServerEnvironment().N8N_INGESTION_SECRET,
  });
  if (response.ok) await wakeNotificationDelivery();
  return response;
}
