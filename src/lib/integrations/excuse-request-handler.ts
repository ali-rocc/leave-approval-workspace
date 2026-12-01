import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { PostgresClient } from "@/lib/database/postgres";
import { storeLeaveRequest } from "@/lib/database/leave-request-repository";
import { excuseRequestSubmissionSchema } from "@/lib/domain/excuse-request";
import { verifyIngestionSignature } from "@/lib/integrations/ingestion-auth";
import { logServerError } from "@/lib/observability/server-error";

type DatabaseDependencies =
  | {
      database: DatabaseSync | PostgresClient;
      databaseProvider?: never;
    }
  | {
      database?: never;
      databaseProvider: () => Promise<PostgresClient>;
    };

type HandlerDependencies = DatabaseDependencies & {
  now?: number;
  secret: string;
};

interface ErrorDetail {
  field: string;
  message: string;
}

function jsonResponse(body: unknown, status: number): Response {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      Pragma: "no-cache",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function errorResponse(
  status: number,
  code: string,
  message: string,
  requestId: string,
  details?: ErrorDetail[],
): Response {
  return jsonResponse(
    {
      error: {
        code,
        message,
        ...(details ? { details } : {}),
        requestId,
      },
    },
    status,
  );
}

export async function handleExcuseRequestIngestion(
  request: Request,
  dependencies: HandlerDependencies,
): Promise<Response> {
  const requestId = randomUUID();
  const rawBody = await request.text();
  const timestamp = request.headers.get("X-Leave-Timestamp");
  const signature = request.headers.get("X-Leave-Signature");

  if (
    !verifyIngestionSignature({
      body: rawBody,
      ...(dependencies.now === undefined ? {} : { now: dependencies.now }),
      secret: dependencies.secret,
      signature,
      timestamp,
    })
  ) {
    return errorResponse(
      401,
      "INVALID_SIGNATURE",
      "The request signature is missing, stale, or invalid",
      requestId,
    );
  }

  let untrustedBody: unknown;
  try {
    untrustedBody = JSON.parse(rawBody);
  } catch {
    return errorResponse(
      400,
      "INVALID_JSON",
      "Request body is not valid JSON",
      requestId,
    );
  }

  const parsed = excuseRequestSubmissionSchema.safeParse(untrustedBody);
  if (!parsed.success) {
    return errorResponse(
      422,
      "VALIDATION_FAILED",
      "Request body is invalid",
      requestId,
      parsed.error.issues.map((issue) => ({
        field: issue.path.join(".") || "$",
        message: issue.message,
      })),
    );
  }

  try {
    const database = dependencies.databaseProvider
      ? await dependencies.databaseProvider()
      : dependencies.database;
    const result = await storeLeaveRequest(database, parsed.data);

    if (result.kind === "unknown_employee") {
      return errorResponse(
        422,
        "UNKNOWN_EMPLOYEE",
        "Employee email is not linked to an active roster entry",
        requestId,
      );
    }
    if (result.kind === "unknown_department") {
      return errorResponse(
        422,
        "UNKNOWN_DEPARTMENT",
        "Department is missing or inactive",
        requestId,
      );
    }
    if (result.kind === "unknown_leave_type") {
      return errorResponse(
        422,
        "UNKNOWN_LEAVE_TYPE",
        "Excuse duration is missing or inactive",
        requestId,
      );
    }
    if (result.kind === "unknown_leave_category") {
      return errorResponse(
        422,
        "UNKNOWN_LEAVE_CATEGORY",
        "Excuse category is missing, unknown, or inactive",
        requestId,
      );
    }
    if (result.kind === "timing_invalid") {
      return errorResponse(
        422,
        "VALIDATION_FAILED",
        "Request timing does not match the excuse duration",
        requestId,
        result.issues,
      );
    }
    if (
      result.kind === "annual_leave_requires_full_day" ||
      result.kind === "annual_schedule_required" ||
      result.kind === "annual_no_chargeable_days"
    ) {
      return errorResponse(
        422,
        "VALIDATION_FAILED",
        "The excuse request does not match the selected request type",
        requestId,
      );
    }
    if (result.kind === "conflict") {
      return errorResponse(
        409,
        "IDEMPOTENCY_CONFLICT",
        "The external request ID was already used for different content",
        requestId,
      );
    }

    return jsonResponse(
      {
        data: {
          idempotentReplay: result.kind === "replay",
          request: result.request,
        },
      },
      result.kind === "created" ? 201 : 200,
    );
  } catch (error) {
    logServerError("excuse_request.ingestion_failed", error, { requestId });
    return errorResponse(
      500,
      "INTERNAL_ERROR",
      "The request could not be stored",
      requestId,
    );
  }
}
