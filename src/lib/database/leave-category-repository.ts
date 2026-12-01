import type { PostgresClient } from "@/lib/database/postgres";
import {
  createLeaveCategorySchema,
  leaveCategoryCode,
  LeaveCategoryError,
  MAX_LEAVE_CATEGORIES,
  type CreateLeaveCategory,
  type LeaveCategory,
} from "@/lib/domain/leave-category";

export async function listLeaveCategories(
  sql: PostgresClient,
): Promise<LeaveCategory[]> {
  return sql<LeaveCategory[]>`select code, name, color, is_active as "isActive",
    max_away_per_day as "maxAwayPerDay", max_days_per_request as "maxDaysPerRequest"
    from public.leave_categories order by display_order, lower(name)`;
}

export async function createLeaveCategory(
  sql: PostgresClient,
  values: CreateLeaveCategory,
): Promise<LeaveCategory> {
  const input = createLeaveCategorySchema.parse(values);
  try {
    return await sql.begin(async (tx) => {
      // Serialize creations so concurrent directors cannot exceed the settings limit.
      await tx`select pg_advisory_xact_lock(hashtext('leave_categories.create'))`;
      const [catalog] = await tx<Array<{ total: number; next_order: number }>>`
        select count(*)::int as total,
          coalesce(max(display_order) filter (where code not in ('permission','other')),0) + 10 as next_order
        from public.leave_categories`;
      if (!catalog || catalog.total >= MAX_LEAVE_CATEGORIES)
        throw new LeaveCategoryError(
          "CATEGORY_LIMIT",
          `The catalog supports up to ${MAX_LEAVE_CATEGORIES} categories, including inactive categories.`,
        );
      const [category] = await tx<LeaveCategory[]>`
        insert into public.leave_categories (code,name,color,max_away_per_day,max_days_per_request,is_active,display_order)
        values (${leaveCategoryCode(input.name)},${input.name},${input.color.toLowerCase()},${input.maxAwayPerDay},${input.maxDaysPerRequest},true,${catalog.next_order})
        returning code,name,color,is_active as "isActive",max_away_per_day as "maxAwayPerDay",max_days_per_request as "maxDaysPerRequest"`;
      if (!category) throw new Error("Category creation returned no row");
      return category;
    });
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "23505"
    )
      throw new LeaveCategoryError(
        "CATEGORY_EXISTS",
        "A category with this name or an equivalent name already exists. Edit or reactivate the existing category, or choose a different name.",
      );
    throw error;
  }
}
