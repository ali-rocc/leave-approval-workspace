import type {
  PostgresClient,
  PostgresTransaction,
} from "@/lib/database/postgres";
import type {
  DepartmentManagerAssignment,
  DepartmentManagerOption,
  DepartmentManagerSettings,
  UpdateDepartmentManagerInput,
} from "@/lib/domain/department-manager";

type Sql = PostgresClient | PostgresTransaction;

interface AssignmentRow {
  department_code: string;
  department_name: string;
  employee_count: number;
  manager_display_name: string | null;
  manager_email: string | null;
  manager_user_id: string | null;
  updated_at: Date | string;
  updated_by_display_name: string | null;
  updated_by_email: string | null;
  updated_by_user_id: string | null;
  version: number;
}

interface ManagerRow {
  display_name: string;
  email: string;
  id: string;
}

export type DepartmentManagerMutationResult =
  | { kind: "ok"; assignment: DepartmentManagerAssignment }
  | { kind: "conflict" }
  | { kind: "department_not_found" }
  | { kind: "invalid_manager" };

function asIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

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
    employeeCount: Number(row.employee_count),
    manager: managerOption(
      row.manager_user_id,
      row.manager_display_name,
      row.manager_email,
    ),
    updatedAt: asIso(row.updated_at),
    updatedBy: managerOption(
      row.updated_by_user_id,
      row.updated_by_display_name,
      row.updated_by_email,
    ),
    version: row.version,
  };
}

async function assignmentRows(
  sql: Sql,
  departmentCode?: string,
): Promise<AssignmentRow[]> {
  return sql<AssignmentRow[]>`
    select assignment.department_code, department.name as department_name,
      assignment.manager_user_id, assignment.version, assignment.updated_at,
      manager.display_name as manager_display_name,
      manager.email as manager_email,
      assignment.updated_by_user_id,
      updater.display_name as updated_by_display_name,
      updater.email as updated_by_email,
      (
        select count(*)::integer
        from public.employee_department_memberships membership
        join public.employees employee on employee.id = membership.employee_id
        where membership.department_code = department.code
          and employee.is_active is true
      ) as employee_count
    from public.department_manager_assignments assignment
    join public.departments department
      on department.code = assignment.department_code
    left join public.users manager on manager.id = assignment.manager_user_id
    left join public.users updater on updater.id = assignment.updated_by_user_id
    where department.is_active is true
      and (${departmentCode ?? null}::text is null
        or assignment.department_code = ${departmentCode ?? null})
    order by lower(department.name)
  `;
}

export async function listManagedDepartmentCodesPostgres(
  sql: PostgresClient,
  managerUserId: string,
): Promise<string[]> {
  const rows = await sql<Array<{ department_code: string }>>`
    select assignment.department_code
    from public.department_manager_assignments assignment
    join public.departments department
      on department.code = assignment.department_code
    where assignment.manager_user_id = ${managerUserId}
      and department.is_active is true
    order by assignment.department_code
  `;
  return rows.map((row) => row.department_code);
}

export async function listDepartmentManagerSettingsPostgres(
  sql: PostgresClient,
): Promise<DepartmentManagerSettings> {
  const [assignments, managers] = await Promise.all([
    assignmentRows(sql),
    sql<ManagerRow[]>`
      select id, display_name, email
      from public.users
      where role = 'manager' and is_active is true
      order by lower(display_name), lower(email)
    `,
  ]);
  return {
    assignments: assignments.map(mapAssignment),
    managers: managers.map((manager) => ({
      displayName: manager.display_name,
      email: manager.email,
      id: manager.id,
    })),
  };
}

export async function updateDepartmentManagerAssignmentPostgres(
  sql: PostgresClient,
  departmentCode: string,
  input: UpdateDepartmentManagerInput,
  actorUserId: string,
): Promise<DepartmentManagerMutationResult> {
  return sql.begin(async (transaction) => {
    await transaction`select pg_advisory_xact_lock(74192502)`;
    const departments = await transaction<Array<{ code: string }>>`
      select code from public.departments
      where code = ${departmentCode} and is_active is true
      for update
    `;
    if (!departments[0]) return { kind: "department_not_found" } as const;

    const existingRows = await transaction<
      Array<{ manager_user_id: string | null; version: number }>
    >`
      select manager_user_id, version
      from public.department_manager_assignments
      where department_code = ${departmentCode}
      for update
    `;
    const existing = existingRows[0];
    if (!existing) {
      throw new Error("Department manager assignment row is missing");
    }
    if (existing.version !== input.version) {
      return { kind: "conflict" } as const;
    }

    if (input.managerUserId) {
      const managers = await transaction<Array<{ id: string }>>`
        select id from public.users
        where id = ${input.managerUserId}
          and role = 'manager' and is_active is true
        for update
      `;
      if (!managers[0]) return { kind: "invalid_manager" } as const;
    }

    if (existing.manager_user_id === input.managerUserId) {
      const current = (await assignmentRows(transaction, departmentCode))[0];
      if (!current) throw new Error("Department assignment could not be read");
      return { kind: "ok", assignment: mapAssignment(current) } as const;
    }

    const updated = await transaction<Array<{ department_code: string }>>`
      update public.department_manager_assignments
      set manager_user_id = ${input.managerUserId},
        updated_by_user_id = ${actorUserId},
        version = version + 1
      where department_code = ${departmentCode}
        and version = ${input.version}
      returning department_code
    `;
    if (!updated[0]) return { kind: "conflict" } as const;

    await transaction`
      insert into public.department_manager_assignment_events (
        department_code, previous_manager_user_id, new_manager_user_id,
        actor_user_id
      ) values (
        ${departmentCode}, ${existing.manager_user_id},
        ${input.managerUserId}, ${actorUserId}
      )
    `;

    const refreshed = (await assignmentRows(transaction, departmentCode))[0];
    if (!refreshed) throw new Error("Updated department assignment is missing");
    return { kind: "ok", assignment: mapAssignment(refreshed) } as const;
  });
}
