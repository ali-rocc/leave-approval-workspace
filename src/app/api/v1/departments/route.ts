import { authErrorResponse, privateJsonResponse } from "@/lib/auth/http";
import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import { getDatabase } from "@/lib/database/client";
import { createDepartment } from "@/lib/database/department-repository";
import {
  createDepartmentSchema,
  DepartmentError,
} from "@/lib/domain/department";
import { logServerError } from "@/lib/observability/server-error";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<Response> {
  const session = await requireApiSession(request, ["director"]);
  if (session instanceof Response) return session;
  if (!validateMutationOrigin(request))
    return authErrorResponse(
      403,
      "INVALID_ORIGIN",
      "The request origin is not allowed",
    );
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return authErrorResponse(400, "INVALID_JSON", "Body must be valid JSON");
  }
  const parsed = createDepartmentSchema.safeParse(body);
  if (!parsed.success)
    return authErrorResponse(
      422,
      "VALIDATION_FAILED",
      "Check the department name, color, and coverage limits.",
      parsed.error.issues.map((issue) => ({
        field: issue.path.join("."),
        message: issue.message,
      })),
    );
  try {
    const department = await createDepartment(await getDatabase(), parsed.data);
    return privateJsonResponse({ data: { department } }, { status: 201 });
  } catch (error) {
    if (error instanceof DepartmentError)
      return authErrorResponse(409, error.code, error.message);
    logServerError("department.create_failed", error);
    return authErrorResponse(
      500,
      "DEPARTMENT_CREATE_FAILED",
      "The department could not be created.",
    );
  }
}
