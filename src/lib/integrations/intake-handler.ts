import { z } from "zod";
import type { PostgresClient } from "@/lib/database/postgres";
import {
  getIntakeCheckpoint,
  IntakeError,
  processIntakeSubmissions,
  receiveSubmission,
} from "@/lib/database/intake-repository";
import { intakeEnvelopeSchema } from "@/lib/domain/intake";
import { verifyIngestionSignature } from "@/lib/integrations/ingestion-auth";
import { logServerError } from "@/lib/observability/server-error";

export function intakeJson(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
export function intakeErrorResponse(error: unknown): Response {
  if (error instanceof IntakeError)
    return intakeJson(
      { error: { code: error.code, message: error.message } },
      error.status,
    );
  if (error instanceof z.ZodError)
    return intakeJson(
      {
        error: {
          code: "VALIDATION_FAILED",
          message: "Check the supplied fields",
          details: error.issues.map((issue) => ({
            field: issue.path.join("."),
            message: issue.message,
          })),
        },
      },
      422,
    );
  logServerError("intake.operation_failed", error);
  return intakeJson(
    {
      error: {
        code: "INTAKE_UNAVAILABLE",
        message: "Submission processing is temporarily unavailable",
      },
    },
    503,
  );
}

async function limitedBody(request: Request): Promise<string> {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 128 * 1024) {
        await reader.cancel();
        throw new IntakeError(
          413,
          "BODY_TOO_LARGE",
          "Intake payload exceeds 128 KB",
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function handleIntakeIntegration(
  request: Request,
  operation: "submissions" | "checkpoint" | "process",
  dependencies: {
    secret: string;
    databaseProvider: () => Promise<PostgresClient>;
    now?: number;
  },
): Promise<Response> {
  try {
    const body = await limitedBody(request);
    if (
      !verifyIngestionSignature({
        body,
        secret: dependencies.secret,
        signature: request.headers.get("X-Leave-Signature"),
        timestamp: request.headers.get("X-Leave-Timestamp"),
        ...(dependencies.now === undefined ? {} : { now: dependencies.now }),
      })
    ) {
      throw new IntakeError(
        401,
        "INVALID_SIGNATURE",
        "The signature is missing, stale, or invalid",
      );
    }
    let untrusted: unknown;
    try {
      untrusted = JSON.parse(body);
    } catch {
      throw new IntakeError(400, "INVALID_JSON", "Body must be valid JSON");
    }
    if (operation === "checkpoint") {
      const input = z
        .strictObject({ sourceId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/) })
        .parse(untrusted);
      return intakeJson({
        data: await getIntakeCheckpoint(
          await dependencies.databaseProvider(),
          input.sourceId,
        ),
      });
    }
    if (operation === "process") {
      const input = z
        .strictObject({ limit: z.number().int().min(1).max(25).default(25) })
        .parse(untrusted);
      return intakeJson({
        data: {
          outcomes: await processIntakeSubmissions(
            await dependencies.databaseProvider(),
            input,
          ),
        },
      });
    }
    const input = intakeEnvelopeSchema.parse(untrusted);
    const sql = await dependencies.databaseProvider();
    const receipt = await receiveSubmission(sql, input);
    // Receipt is already durable. Even if this immediate processing pass fails,
    // the scheduled worker will recover it without requiring another form row.
    try {
      const [outcome] = await processIntakeSubmissions(sql, {
        id: receipt.submissionId,
      });
      if (outcome) {
        receipt.state = outcome.state;
        receipt.requestId = outcome.requestId;
      }
    } catch (error) {
      logServerError("intake.received_processing_deferred", error);
    }
    return intakeJson({ data: receipt }, receipt.replay ? 200 : 201);
  } catch (error) {
    return intakeErrorResponse(error);
  }
}
