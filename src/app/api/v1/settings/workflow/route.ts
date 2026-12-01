import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import {
  getWorkflowSettings,
  updateWorkflowSettings,
} from "@/lib/database/approval-repository";
import { getDatabase } from "@/lib/database/client";
import { workflowSettingsUpdateSchema } from "@/lib/domain/approval";

export const runtime = "nodejs";

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function GET(request: Request): Promise<Response> {
  const session = await requireApiSession(request, ["director"]);
  if (session instanceof Response) return session;
  return json({ data: await getWorkflowSettings(await getDatabase()) });
}

export async function PATCH(request: Request): Promise<Response> {
  const session = await requireApiSession(request, ["director"]);
  if (session instanceof Response) return session;
  if (!validateMutationOrigin(request)) {
    return json(
      {
        error: { code: "INVALID_ORIGIN", message: "Request origin is invalid" },
      },
      403,
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(
      { error: { code: "INVALID_JSON", message: "Body must be valid JSON" } },
      400,
    );
  }
  const parsed = workflowSettingsUpdateSchema.safeParse(body);
  if (!parsed.success) {
    return json(
      {
        error: {
          code: "VALIDATION_FAILED",
          message: "Workflow settings are invalid",
          details: parsed.error.issues.map((issue) => ({
            field: issue.path.join(".") || "$",
            message: issue.message,
          })),
        },
      },
      422,
    );
  }
  return json({
    data: await updateWorkflowSettings(
      await getDatabase(),
      session.user,
      parsed.data,
    ),
  });
}
