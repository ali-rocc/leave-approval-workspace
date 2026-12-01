import { ZodError } from "zod";

import { authErrorResponse, privateJsonResponse } from "@/lib/auth/http";
import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import { getDatabase } from "@/lib/database/client";
import { updateDepartmentManagerAssignment } from "@/lib/database/department-manager-repository";
import {
  departmentManagerRouteParamsSchema,
  updateDepartmentManagerInputSchema,
} from "@/lib/domain/department-manager";
import { logServerError } from "@/lib/observability/server-error";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ departmentCode: string }>;
}

export async function PATCH(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const session = await requireApiSession(request, ["director"]);
  if (session instanceof Response) return session;
  if (!validateMutationOrigin(request)) {
    return authErrorResponse(
      403,
      "INVALID_ORIGIN",
      "The request origin is not allowed",
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return authErrorResponse(400, "INVALID_JSON", "Body must be valid JSON");
  }

  try {
    const { departmentCode } = departmentManagerRouteParamsSchema.parse(
      await context.params,
    );
    const input = updateDepartmentManagerInputSchema.parse(body);
    const result = await updateDepartmentManagerAssignment(
      await getDatabase(),
      departmentCode,
      input,
      session.user.id,
    );

    switch (result.kind) {
      case "ok":
        return privateJsonResponse({ data: { assignment: result.assignment } });
      case "conflict":
        return authErrorResponse(
          409,
          "VERSION_CONFLICT",
          "This department assignment changed. Reload and try again.",
        );
      case "department_not_found":
        return authErrorResponse(
          404,
          "DEPARTMENT_NOT_FOUND",
          "The selected department is missing or inactive",
        );
      case "invalid_manager":
        return authErrorResponse(
          422,
          "INVALID_MANAGER",
          "Select an active Direct Supervisor account",
        );
    }
  } catch (error) {
    if (error instanceof ZodError) {
      return authErrorResponse(
        422,
        "VALIDATION_FAILED",
        "Department supervisor changes are invalid",
        error.issues.map((issue) => ({
          field: issue.path.join(".") || "$",
          message: issue.message,
        })),
      );
    }
    logServerError("department_manager.assignment_failed", error);
    return authErrorResponse(
      500,
      "DEPARTMENT_MANAGER_UPDATE_FAILED",
      "The department supervisor could not be updated",
    );
  }
}
