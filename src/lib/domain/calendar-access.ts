import type { AuthUser, UserRole } from "@/lib/domain/auth";
import type { CalendarEvent, CalendarSettings } from "@/lib/domain/calendar";

export interface CalendarAccessScope {
  /**
   * `null` means organization-wide calendar visibility. A concrete list means
   * the response must be restricted to those departments. An empty list is a
   * valid supervisor scope and must return no department data.
   */
  departmentCodes: readonly string[] | null;
  canViewCapacityDashboard: boolean;
}

export function roleCanViewCapacityDashboard(role: UserRole): boolean {
  return role === "director" || role === "hr_manager" || role === "manager";
}

export function createCalendarAccessScope(
  role: UserRole,
  managedDepartmentCodes: readonly string[] = [],
): CalendarAccessScope {
  return {
    canViewCapacityDashboard: roleCanViewCapacityDashboard(role),
    departmentCodes:
      role === "manager" ? [...new Set(managedDepartmentCodes)].sort() : null,
  };
}

export function filterCalendarEventsForScope(
  events: readonly CalendarEvent[],
  scope: CalendarAccessScope,
): CalendarEvent[] {
  if (scope.departmentCodes === null) return [...events];
  const permittedDepartments = new Set(scope.departmentCodes);
  return events.filter((event) =>
    permittedDepartments.has(event.departmentCode),
  );
}

function viewerCalendarSettings(settings: CalendarSettings): CalendarSettings {
  return {
    ...settings,
    general: {
      ...settings.general,
      countPendingTowardLimits: false,
    },
    categories: settings.categories.map((category) => ({
      ...category,
      maxAwayPerDay: Number.MAX_SAFE_INTEGER,
      maxDaysPerRequest: Number.MAX_SAFE_INTEGER,
    })),
    departmentLimits: settings.departmentLimits.map((limit) => ({
      departmentCode: limit.departmentCode,
      color: limit.color,
      staffCount: 0,
      maxAwayPerDay: Number.MAX_SAFE_INTEGER,
      warningAt: Number.MAX_SAFE_INTEGER,
    })),
    doctorSchedules: [],
    updatedAt: "",
  };
}

function capacityCalendarSettings(
  settings: CalendarSettings,
  scope: CalendarAccessScope,
): CalendarSettings {
  const permittedDepartments =
    scope.departmentCodes === null ? null : new Set(scope.departmentCodes);
  const departmentVisible = (departmentCode: string) =>
    permittedDepartments === null || permittedDepartments.has(departmentCode);

  return {
    ...settings,
    general: { ...settings.general },
    categories: settings.categories.map((category) => ({ ...category })),
    departmentLimits: settings.departmentLimits
      .filter((limit) => departmentVisible(limit.departmentCode))
      .map((limit) => ({ ...limit })),
    departments: settings.departments
      .filter((department) => departmentVisible(department.code))
      .map((department) => ({ ...department })),
    // Schedule source notes remain a Medical Director-only implementation
    // detail. HR and supervisors receive the staffing limits they need without
    // exposing the director's schedule configuration payload.
    doctorSchedules: [],
    updatedAt: "",
  };
}

export function calendarSettingsForUser(
  settings: CalendarSettings,
  scope: CalendarAccessScope,
  user: Pick<AuthUser, "role">,
): CalendarSettings {
  if (user.role === "director") return settings;
  if (scope.canViewCapacityDashboard) {
    return capacityCalendarSettings(settings, scope);
  }
  return viewerCalendarSettings(settings);
}
