import { z } from "zod";

import { getNotificationEnvironment } from "@/lib/config/env";
import { verifyNotificationBearer } from "@/lib/integrations/notification-auth";
import { renderNotificationEmail } from "@/lib/integrations/notification-email";
import { claimNotificationJobs } from "@/lib/integrations/notification-outbox";
import { logServerError } from "@/lib/observability/server-error";

export const runtime = "nodejs";

const claimSchema = z.object({
  leaseSeconds: z.number().int().min(30).max(1_800).default(300),
  limit: z.number().int().min(1).max(25).default(10),
  workerId: z.string().trim().min(1).max(100).default("n8n-email-delivery"),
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

export async function POST(request: Request): Promise<Response> {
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

  let body: unknown = {};
  const rawBody = await request.text();
  if (rawBody.trim()) {
    try {
      body = JSON.parse(rawBody);
    } catch {
      return json(
        { error: { code: "INVALID_JSON", message: "Body must be valid JSON" } },
        400,
      );
    }
  }

  const parsed = claimSchema.safeParse(body);
  if (!parsed.success) {
    return json(
      {
        error: {
          code: "VALIDATION_FAILED",
          message: "Claim parameters are invalid",
        },
      },
      422,
    );
  }

  try {
    const claimed = await claimNotificationJobs({
      ...parsed.data,
      emailChangeTokenSecret: environment.N8N_NOTIFICATION_SECRET,
    });
    return json(
      {
        data: {
          jobs: claimed.map((job) =>
            renderNotificationEmail(job, environment.APP_BASE_URL),
          ),
        },
      },
      200,
    );
  } catch (error) {
    logServerError("notification.claim_failed", error);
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
