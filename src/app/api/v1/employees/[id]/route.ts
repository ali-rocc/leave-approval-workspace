import { ZodError } from "zod";

import { authErrorResponse, privateJsonResponse } from "@/lib/auth/http";
import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import {
  archiveRosterEmployee,
  EmployeeManagementError,
  updateRosterEmployee,
} from "@/lib/database/employee-repository";
import { getDatabase } from "@/lib/database/client";
import {
  archiveEmployeeInputSchema,
  updateEmployeeInputSchema,
} from "@/lib/domain/employee";
import { wakeNotificationDelivery } from "@/lib/integrations/notification-webhook";
import { logServerError } from "@/lib/observability/server-error";
import { isEmployeeDepartmentEditingEnabled } from "@/lib/config/employee-department-editing";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

function validationResponse(error: ZodError, message: string): Response {
  return authErrorResponse(
    422,
    "VALIDATION_FAILED",
    message,
    error.issues.map((issue) => ({
      field: issue.path.join(".") || "$",
      message: issue.message,
    })),
  );
}

function employeeManagementErrorResponse(
  error: EmployeeManagementError,
): Response {
  switch (error.code) {
    case "employee_not_found":
      return authErrorResponse(404, "EMPLOYEE_NOT_FOUND", error.message);
    case "department_not_found":
      return authErrorResponse(422, "DEPARTMENT_NOT_FOUND", error.message);
    case "doctor_department_change":
      return authErrorResponse(422, "DOCTOR_DEPARTMENT_CHANGE", error.message);
    case "employee_email_exists":
      return authErrorResponse(409, "EMPLOYEE_EMAIL_EXISTS", error.message);
    case "employee_name_exists":
      return authErrorResponse(409, "EMPLOYEE_NAME_EXISTS", error.message);
    case "doctor_alias_exists":
      return authErrorResponse(409, "EMPLOYEE_ALIAS_EXISTS", error.message);
    case "stale_version":
      return authErrorResponse(409, "VERSION_CONFLICT", error.message);
  }
}

async function readJson(
  request: Request,
): Promise<
  { kind: "ok"; body: unknown } | { kind: "error"; response: Response }
> {
  try {
    return { kind: "ok", body: await request.json() };
  } catch {
    return {
      kind: "error",
      response: authErrorResponse(
        400,
        "INVALID_JSON",
        "Body must be valid JSON",
      ),
    };
  }
}

export async function PATCH(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const session = await requireApiSession(request, ["hr_manager", "director"]);
  if (session instanceof Response) {
    return session;
  }
  if (!validateMutationOrigin(request)) {
    return authErrorResponse(
      403,
      "INVALID_ORIGIN",
      "The request origin is not allowed",
    );
  }

  const parsedBody = await readJson(request);
  if (parsedBody.kind === "error") {
    return parsedBody.response;
  }

  try {
    const { id } = await context.params;
    const input = updateEmployeeInputSchema.parse(parsedBody.body);
    if (
      input.departmentCode !== undefined &&
      !isEmployeeDepartmentEditingEnabled()
    )
      return authErrorResponse(
        403,
        "DEPARTMENT_EDITING_DISABLED",
        "Department changes are available only in the isolated test app.",
      );
    const employee = await updateRosterEmployee(
      await getDatabase(),
      id,
      input,
      session.user.id,
    );
    if (
      input.birthDate !== undefined ||
      input.email !== undefined ||
      input.isActive !== undefined
    ) {
      await wakeNotificationDelivery();
    }
    return privateJsonResponse({ data: { employee } });
  } catch (error) {
    if (error instanceof ZodError) {
      return validationResponse(error, "Employee changes are invalid");
    }
    if (error instanceof EmployeeManagementError) {
      return employeeManagementErrorResponse(error);
    }
    logServerError("employee.update_failed", error);
    return authErrorResponse(
      500,
      "EMPLOYEE_UPDATE_FAILED",
      "The employee could not be updated",
    );
  }
}

export async function DELETE(
  request: Request,
  context: RouteContext,
): Promise<Response> {
  const session = await requireApiSession(request, ["hr_manager", "director"]);
  if (session instanceof Response) {
    return session;
  }
  if (!validateMutationOrigin(request)) {
    return authErrorResponse(
      403,
      "INVALID_ORIGIN",
      "The request origin is not allowed",
    );
  }

  const parsedBody = await readJson(request);
  if (parsedBody.kind === "error") {
    return parsedBody.response;
  }

  try {
    const { id } = await context.params;
    const { version } = archiveEmployeeInputSchema.parse(parsedBody.body);
    const employee = await archiveRosterEmployee(
      await getDatabase(),
      id,
      version,
      session.user.id,
    );
    return privateJsonResponse({ data: { employee } });
  } catch (error) {
    if (error instanceof ZodError) {
      return validationResponse(error, "Employee archive request is invalid");
    }
    if (error instanceof EmployeeManagementError) {
      return employeeManagementErrorResponse(error);
    }
    logServerError("employee.archive_failed", error);
    return authErrorResponse(
      500,
      "EMPLOYEE_ARCHIVE_FAILED",
      "The employee could not be archived",
    );
  }
}
