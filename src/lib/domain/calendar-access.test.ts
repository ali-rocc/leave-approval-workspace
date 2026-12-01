import { describe, expect, it } from "vitest";

import {
  calendarSettingsForUser,
  createCalendarAccessScope,
  filterCalendarEventsForScope,
  roleCanViewCapacityDashboard,
} from "@/lib/domain/calendar-access";
import type { CalendarEvent, CalendarSettings } from "@/lib/domain/calendar";

const departments = [
  { code: "dental_assistants", name: "Dental Assistants" },
  { code: "sterilization", name: "Sterilization" },
  { code: "radiology", name: "Radiology" },
  { code: "reception", name: "Reception" },
];

const settings: CalendarSettings = {
  general: {
    clinicName: "Leave Approval Workspace",
    weekStartsOn: 0,
    highlightFriday: true,
    countPendingTowardLimits: true,
    compactEvents: false,
  },
  categories: [
    {
      code: "annual_leave",
      name: "Annual Leave",
      color: "#2563eb",
      maxAwayPerDay: 3,
      maxDaysPerRequest: 30,
      isActive: true,
    },
  ],
  departmentLimits: departments.map((department, index) => ({
    departmentCode: department.code,
    color: "#64748b",
    staffCount: 5 + index,
    maxAwayPerDay: 2,
    warningAt: 1,
  })),
  doctorSchedules: [
    {
      alternatingWeekAnchor: null,
      code: "doctor_one",
      displayName: "Doctor One",
      entries: [],
      sourceNote: "Private schedule source",
      specialty: "General Dentistry",
    },
  ],
  departments,
  updatedAt: "2026-08-05T12:00:00.000Z",
};

function event(id: string, departmentCode: string): CalendarEvent {
  const department = departments.find((item) => item.code === departmentCode);
  return {
    annualLeaveDates: [],
    categoryCode: "annual_leave",
    categoryColor: "#2563eb",
    categoryName: "Annual Leave",
    departmentCode,
    departmentColor: "#64748b",
    departmentName: department?.name ?? departmentCode,
    decisionState: "director_approved",
    durationMinutes: null,
    employeeName: `Employee ${id}`,
    endDate: "2026-08-06",
    endTime: null,
    id,
    leaveType: "full_day",
    requestKind: "leave",
    scheduleDoctorCode: null,
    scheduleDoctorName: null,
    scheduleSourceNote: null,
    scheduleSpecialty: null,
    scheduleStatus: "not_applicable",
    scheduledShifts: [],
    startDate: "2026-08-06",
    startTime: null,
    status: "approved",
    submittedAt: "2026-08-01T09:00:00.000Z",
  };
}

describe("calendar role and department scope", () => {
  it("gives HR and Medical Directors organization-wide capacity visibility", () => {
    expect(roleCanViewCapacityDashboard("hr_manager")).toBe(true);
    expect(roleCanViewCapacityDashboard("director")).toBe(true);

    const hrScope = createCalendarAccessScope("hr_manager");
    const hrSettings = calendarSettingsForUser(settings, hrScope, {
      role: "hr_manager",
    });

    expect(hrScope.departmentCodes).toBeNull();
    expect(hrSettings.departments).toEqual(departments);
    expect(hrSettings.departmentLimits[0]).toMatchObject({
      maxAwayPerDay: 2,
      warningAt: 1,
    });
    expect(hrSettings.general.countPendingTowardLimits).toBe(true);
    expect(hrSettings.doctorSchedules).toEqual([]);
  });

  it("lets one supervisor cover multiple assigned departments only", () => {
    const scope = createCalendarAccessScope("manager", [
      "sterilization",
      "dental_assistants",
      "radiology",
      "sterilization",
    ]);
    const scopedSettings = calendarSettingsForUser(settings, scope, {
      role: "manager",
    });
    const scopedEvents = filterCalendarEventsForScope(
      [
        event("1", "dental_assistants"),
        event("2", "sterilization"),
        event("3", "radiology"),
        event("4", "reception"),
      ],
      scope,
    );

    expect(scope.departmentCodes).toEqual([
      "dental_assistants",
      "radiology",
      "sterilization",
    ]);
    expect(scopedSettings.departments.map((item) => item.code)).toEqual([
      "dental_assistants",
      "sterilization",
      "radiology",
    ]);
    expect(scopedSettings.departmentLimits).toHaveLength(3);
    expect(scopedEvents.map((item) => item.id)).toEqual(["1", "2", "3"]);
  });

  it("returns an empty dashboard scope to an unassigned supervisor", () => {
    const scope = createCalendarAccessScope("manager", []);
    const scopedSettings = calendarSettingsForUser(settings, scope, {
      role: "manager",
    });

    expect(
      filterCalendarEventsForScope([event("1", "reception")], scope),
    ).toEqual([]);
    expect(scopedSettings.departments).toEqual([]);
    expect(scopedSettings.departmentLimits).toEqual([]);
  });

  it("preserves the viewer calendar while withholding capacity thresholds", () => {
    const scope = createCalendarAccessScope("viewer");
    const viewerSettings = calendarSettingsForUser(settings, scope, {
      role: "viewer",
    });

    expect(scope.departmentCodes).toBeNull();
    expect(roleCanViewCapacityDashboard("viewer")).toBe(false);
    expect(viewerSettings.general.countPendingTowardLimits).toBe(false);
    expect(viewerSettings.departmentLimits[0]).toMatchObject({
      staffCount: 0,
      maxAwayPerDay: Number.MAX_SAFE_INTEGER,
      warningAt: Number.MAX_SAFE_INTEGER,
    });
  });
});
