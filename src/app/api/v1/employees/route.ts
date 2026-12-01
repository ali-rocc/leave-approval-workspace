import { ZodError } from "zod";

import { authErrorResponse, privateJsonResponse } from "@/lib/auth/http";
import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import {
  createRosterEmployee,
  EmployeeManagementError,
  listEmployeeDepartments,
  listRosterEmployees,
} from "@/lib/database/employee-repository";
import { getDatabase } from "@/lib/database/client";
import { createEmployeeInputSchema } from "@/lib/domain/employee";
import { isEmployeeDepartmentEditingEnabled } from "@/lib/config/employee-department-editing";
import { isServiceLeaveEnabled } from "@/lib/config/service-leave";
import { wakeNotificationDelivery } from "@/lib/integrations/notification-webhook";
import { logServerError } from "@/lib/observability/server-error";

export const runtime = "nodejs";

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
    case "employee_not_found":
      return authErrorResponse(404, "EMPLOYEE_NOT_FOUND", error.message);
    case "stale_version":
      return authErrorResponse(409, "VERSION_CONFLICT", error.message);
  }
}

export async function GET(request: Request): Promise<Response> {
  const session = await requireApiSession(request, ["hr_manager", "director"]);
  if (session instanceof Response) {
    return session;
  }

  const database = await getDatabase();
  return privateJsonResponse({
    data: {
      departmentEditingEnabled: isEmployeeDepartmentEditingEnabled(),
      ...(isServiceLeaveEnabled() ? { serviceLeaveEnabled: true } : {}),
      departments: await listEmployeeDepartments(database),
      employees: await listRosterEmployees(database),
    },
  });
}

export async function POST(request: Request): Promise<Response> {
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return authErrorResponse(400, "INVALID_JSON", "Body must be valid JSON");
  }

  try {
    const input = createEmployeeInputSchema.parse(body);
    const employee = await createRosterEmployee(
      await getDatabase(),
      input,
      session.user.id,
    );
    if (input.birthDate) {
      await wakeNotificationDelivery();
    }
    return privateJsonResponse({ data: { employee } }, { status: 201 });
  } catch (error) {
    if (error instanceof ZodError) {
      return validationResponse(error, "Employee details are invalid");
    }
    if (error instanceof EmployeeManagementError) {
      return employeeManagementErrorResponse(error);
    }
    logServerError("employee.creation_failed", error);
    return authErrorResponse(
      500,
      "EMPLOYEE_CREATE_FAILED",
      "The employee could not be created",
    );
  }
}
