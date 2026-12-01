import type { PostgresClient } from "@/lib/database/postgres";
import {
  createDepartmentSchema,
  departmentCode,
  DepartmentError,
  MAX_DEPARTMENTS,
  type CreateDepartment,
  type CreatedDepartment,
  type Department,
} from "@/lib/domain/department";

export async function listDepartments(
  sql: PostgresClient,
): Promise<Department[]> {
  // Inactive departments remain available for historical registry filters.
  return sql<
    Department[]
  >`select code, name, is_active as "isActive" from public.departments order by lower(name)`;
}

export async function createDepartment(
  sql: PostgresClient,
  values: CreateDepartment,
): Promise<CreatedDepartment> {
  const input = createDepartmentSchema.parse(values);
  const code = departmentCode(input.name);
  const duplicate = () =>
    new DepartmentError(
      "DEPARTMENT_EXISTS",
      "A department with this name or an equivalent name already exists. Choose a different name.",
    );
  try {
    return await sql.begin(async (tx) => {
      // Serialize name checks and capacity checks across concurrent director requests.
      await tx`select pg_advisory_xact_lock(hashtext('departments.create'))`;
      const existing =
        await tx`select code from public.departments where code = ${code} or lower(trim(name)) = lower(${input.name})`;
      if (existing.length) throw duplicate();
      const [catalog] = await tx<
        Array<{ total: number }>
      >`select count(*)::int as total from public.departments`;
      if (!catalog || catalog.total >= MAX_DEPARTMENTS)
        throw new DepartmentError(
          "DEPARTMENT_LIMIT",
          `The directory supports up to ${MAX_DEPARTMENTS} departments, including inactive departments.`,
        );
      await tx`insert into public.departments (code, name, is_active) values (${code}, ${input.name}, true)`;
      await tx`insert into public.department_limits (department_code, color, max_away_per_day, warning_at, staff_count)
        values (${code}, ${input.color.toLowerCase()}, ${input.maxAwayPerDay}, ${input.warningAt}, 0)`;
      // The existing department insert trigger creates this unassigned routing row.
      // Fail atomically if the deployment is missing the routing trigger.
      const routing =
        await tx`select department_code from public.department_manager_assignments where department_code = ${code}`;
      if (routing.length !== 1)
        throw new Error("Department routing is not configured");
      return {
        ...input,
        code,
        color: input.color.toLowerCase(),
        isActive: true,
        staffCount: 0,
      };
    });
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "23505"
    )
      throw duplicate();
    throw error;
  }
}
