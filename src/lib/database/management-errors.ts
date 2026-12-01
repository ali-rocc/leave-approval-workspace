export type UserManagementErrorCode =
  | "email_exists"
  | "last_active_director"
  | "manager_has_departments"
  | "user_not_found";

export class UserManagementError extends Error {
  readonly code: UserManagementErrorCode;

  constructor(code: UserManagementErrorCode, message: string) {
    super(message);
    this.name = "UserManagementError";
    this.code = code;
  }
}

export type EmployeeManagementErrorCode =
  | "department_not_found"
  | "doctor_department_change"
  | "doctor_alias_exists"
  | "employee_email_exists"
  | "employee_name_exists"
  | "employee_not_found"
  | "stale_version";

export class EmployeeManagementError extends Error {
  constructor(
    readonly code: EmployeeManagementErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "EmployeeManagementError";
  }
}
