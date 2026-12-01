import "server-only";

import type { PostgresClient } from "@/lib/database/postgres";
import { listManagedDepartmentCodesPostgres } from "@/lib/database/postgres-department-manager-repository";
import {
  createCalendarAccessScope,
  type CalendarAccessScope,
} from "@/lib/domain/calendar-access";
import type { AuthUser } from "@/lib/domain/auth";

/**
 * Resolve the authenticated user's calendar scope on the server. Direct
 * Supervisors are constrained to every active department assigned to their
 * account; HR and Medical Directors retain organization-wide visibility.
 */
export async function getCalendarAccessScope(
  database: PostgresClient,
  user: AuthUser,
): Promise<CalendarAccessScope> {
  const managedDepartmentCodes =
    user.role === "manager"
      ? await listManagedDepartmentCodesPostgres(database, user.id)
      : [];

  return createCalendarAccessScope(user.role, managedDepartmentCodes);
}
