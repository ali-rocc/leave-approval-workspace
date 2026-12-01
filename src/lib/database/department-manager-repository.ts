import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { PostgresClient } from "@/lib/database/postgres";
import {
  listDepartmentManagerSettingsPostgres,
  type DepartmentManagerMutationResult,
  updateDepartmentManagerAssignmentPostgres,
} from "@/lib/database/postgres-department-manager-repository";
import { isPostgresDatabase } from "@/lib/database/runtime-database";
import type {
  DepartmentManagerAssignment,
  DepartmentManagerOption,
  DepartmentManagerSettings,
  UpdateDepartmentManagerInput,
} from "@/lib/domain/department-manager";

interface AssignmentRow {
  department_code: string;
  department_name: string;
  employee_count: number;
  manager_display_name: string | null;
  manager_email: string | null;
  manager_user_id: string | null;
  updated_at: string;
  updated_by_display_name: string | null;
  updated_by_email: string | null;
  updated_by_user_id: string | null;
  version: number;
}

const assignmentProjection = `
  select assignment.department_code, department.name as department_name,
    assignment.manager_user_id, assignment.version, assignment.updated_at,
    manager.display_name as manager_display_name,
    manager.email as manager_email,
    assignment.updated_by_user_id,
    updater.display_name as updated_by_display_name,
    updater.email as updated_by_email,
    (
      select count(*) from employees employee
      where employee.department_code = department.code
        and employee.is_active = 1
    ) as employee_count
  from department_manager_assignments assignment
  join departments department on department.code = assignment.department_code
  left join users manager on manager.id = assignment.manager_user_id
  left join users updater on updater.id = assignment.updated_by_user_id
`;

function managerOption(
  id: string | null,
  displayName: string | null,
  email: string | null,
): DepartmentManagerOption | null {
  return id && displayName && email ? { displayName, email, id } : null;
}

function mapAssignment(row: AssignmentRow): DepartmentManagerAssignment {
  return {
    departmentCode: row.department_code,
    departmentName: row.department_name,
    employeeCount: row.employee_count,
    manager: managerOption(
      row.manager_user_id,
      row.manager_display_name,
      row.manager_email,
    ),
    updatedAt: row.updated_at,
    updatedBy: managerOption(
      row.updated_by_user_id,
      row.updated_by_display_name,
      row.updated_by_email,
    ),
    version: row.version,
  };
}

function listSqliteAssignments(
  database: DatabaseSync,
  departmentCode?: string,
): DepartmentManagerAssignment[] {
  const rows = departmentCode
    ? (database
        .prepare(
          `${assignmentProjection}
           where department.is_active = 1 and assignment.department_code = ?`,
        )
        .all(departmentCode) as unknown as AssignmentRow[])
    : (database
        .prepare(
          `${assignmentProjection}
           where department.is_active = 1
           order by department.name collate nocase`,
        )
        .all() as unknown as AssignmentRow[]);
  return rows.map(mapAssignment);
}

export function listDepartmentManagerSettings(
  database: DatabaseSync,
): DepartmentManagerSettings;
export function listDepartmentManagerSettings(
  database: PostgresClient,
): Promise<DepartmentManagerSettings>;
export function listDepartmentManagerSettings(
  database: DatabaseSync | PostgresClient,
): DepartmentManagerSettings | Promise<DepartmentManagerSettings> {
  if (isPostgresDatabase(database)) {
    return listDepartmentManagerSettingsPostgres(database);
  }
  const managers = database
    .prepare(
      `select id, display_name, email from users
       where role = 'manager' and is_active = 1
       order by display_name collate nocase, email collate nocase`,
    )
    .all() as unknown as Array<{
    display_name: string;
    email: string;
    id: string;
  }>;
  return {
    assignments: listSqliteAssignments(database),
    managers: managers.map((manager) => ({
      displayName: manager.display_name,
      email: manager.email,
      id: manager.id,
    })),
  };
}

export function updateDepartmentManagerAssignment(
  database: DatabaseSync,
  departmentCode: string,
  input: UpdateDepartmentManagerInput,
  actorUserId: string,
): DepartmentManagerMutationResult;
export function updateDepartmentManagerAssignment(
  database: PostgresClient,
  departmentCode: string,
  input: UpdateDepartmentManagerInput,
  actorUserId: string,
): Promise<DepartmentManagerMutationResult>;
export function updateDepartmentManagerAssignment(
  database: DatabaseSync | PostgresClient,
  departmentCode: string,
  input: UpdateDepartmentManagerInput,
  actorUserId: string,
): DepartmentManagerMutationResult | Promise<DepartmentManagerMutationResult> {
  if (isPostgresDatabase(database)) {
    return updateDepartmentManagerAssignmentPostgres(
      database,
      departmentCode,
      input,
      actorUserId,
    );
  }

  database.exec("begin immediate");
  try {
    const department = database
      .prepare("select code from departments where code = ? and is_active = 1")
      .get(departmentCode);
    if (!department) {
      database.exec("rollback");
      return { kind: "department_not_found" };
    }
    const existing = database
      .prepare(
        `select manager_user_id, version from department_manager_assignments
         where department_code = ?`,
      )
      .get(departmentCode) as
      { manager_user_id: string | null; version: number } | undefined;
    if (!existing) throw new Error("Department assignment row is missing");
    if (existing.version !== input.version) {
      database.exec("rollback");
      return { kind: "conflict" };
    }
    if (input.managerUserId) {
      const manager = database
        .prepare(
          `select id from users
           where id = ? and role = 'manager' and is_active = 1`,
        )
        .get(input.managerUserId);
      if (!manager) {
        database.exec("rollback");
        return { kind: "invalid_manager" };
      }
    }
    if (existing.manager_user_id !== input.managerUserId) {
      const now = new Date().toISOString();
      database
        .prepare(
          `update department_manager_assignments
           set manager_user_id = ?, updated_by_user_id = ?,
             version = version + 1, updated_at = ?
           where department_code = ? and version = ?`,
        )
        .run(
          input.managerUserId,
          actorUserId,
          now,
          departmentCode,
          input.version,
        );
      database
        .prepare(
          `insert into department_manager_assignment_events (
             id, department_code, previous_manager_user_id,
             new_manager_user_id, actor_user_id, created_at
           ) values (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          randomUUID(),
          departmentCode,
          existing.manager_user_id,
          input.managerUserId,
          actorUserId,
          now,
        );
    }
    const assignment = listSqliteAssignments(database, departmentCode)[0];
    if (!assignment)
      throw new Error("Updated department assignment is missing");
    database.exec("commit");
    return { kind: "ok", assignment };
  } catch (error) {
    database.exec("rollback");
    throw error;
  }
}

export type { DepartmentManagerMutationResult };
