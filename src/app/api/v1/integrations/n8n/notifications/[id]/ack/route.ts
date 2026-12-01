import { z } from "zod";

import { getNotificationEnvironment } from "@/lib/config/env";
import { verifyNotificationBearer } from "@/lib/integrations/notification-auth";
import { acknowledgeNotificationJob } from "@/lib/integrations/notification-outbox";
import { logServerError } from "@/lib/observability/server-error";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

const idSchema = z.string().uuid();
const acknowledgementSchema = z.object({
  leaseToken: z.string().uuid(),
  providerMessageId: z.string().trim().max(500).optional(),
});

function json(body: unknown, status: number): Response {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      Pragma: "no-cache",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export async function POST(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const environment = getNotificationEnvironment();
  if (
    !verifyNotificationBearer(
      request.headers.get("authorization"),
      environment.N8N_NOTIFICATION_SECRET,
    )
  ) {
    return json(
      { error: { code: "AUTHENTICATION_FAILED", message: "Access denied" } },
      401,
    );
  }

  const { id } = await context.params;
  const parsedId = idSchema.safeParse(id);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(
      { error: { code: "INVALID_JSON", message: "Body must be valid JSON" } },
      400,
    );
  }
  const parsedBody = acknowledgementSchema.safeParse(body);
  if (!parsedId.success || !parsedBody.success) {
    return json(
      {
        error: {
          code: "VALIDATION_FAILED",
          message: "Acknowledgement data is invalid",
        },
      },
      422,
    );
  }

  try {
    const acknowledged = await acknowledgeNotificationJob({
      id: parsedId.data,
      leaseToken: parsedBody.data.leaseToken,
      ...(parsedBody.data.providerMessageId === undefined
        ? {}
        : { providerMessageId: parsedBody.data.providerMessageId }),
    });
    if (!acknowledged) {
      return json(
        {
          error: {
            code: "LEASE_CONFLICT",
            message: "This delivery lease is no longer current",
          },
        },
        409,
      );
    }
    return json({ data: { acknowledged: true } }, 200);
  } catch (error) {
    logServerError("notification.acknowledgement_failed", error);
    return json(
      {
        error: {
          code: "DELIVERY_QUEUE_UNAVAILABLE",
          message: "The notification queue is temporarily unavailable",
        },
      },
      503,
    );
  }
}
