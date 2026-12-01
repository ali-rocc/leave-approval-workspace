"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";

import { createCalendarEventCache } from "@/app/calendar-event-cache";

import { DirectorSettingsPanels } from "@/app/_components/director-settings-panels";
import { AddLeaveCategory } from "@/app/_components/add-leave-category";
import { AddDepartment } from "@/app/_components/add-department";
import type { CreatedDepartment } from "@/lib/domain/department";
import { SecureSidebar } from "@/app/_components/secure-shell";
import { SubmissionNotice } from "@/app/_components/submission-notice";
import type {
  CalendarEvent,
  CalendarSettings,
  CalendarSettingsUpdate,
  DoctorScheduleEntry,
  DoctorScheduleSetting,
} from "@/lib/domain/calendar";
import type { AuthUser } from "@/lib/domain/auth";
import { roleCanViewCapacityDashboard } from "@/lib/domain/calendar-access";
import {
  isProtectedLeaveCategory,
  type LeaveCategory,
} from "@/lib/domain/leave-category";

interface CalendarWorkspaceProps {
  initialEvents: CalendarEvent[];
  initialMonth: string;
  initialSettings: CalendarSettings;
  initialSettingsTab?: SettingsTab;
  today: string;
  currentUser: AuthUser;
  openSettingsOnLoad?: boolean;
  settingsPage?: boolean;
}

export type SettingsTab =
  | "general"
  | "categories"
  | "limits"
  | "schedules"
  | "employees"
  | "workflow"
  | "users";

const weekdayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const fullWeekdayNames = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const departmentShortLabels: Record<string, string> = {
  doctors: "Dr",
  nursing: "N/DA",
  radiology: "Rad",
  sterilization: "Ster",
  laboratory: "Lab",
  reception: "Rec",
};

function Icon({ name }: { name: string }) {
  const paths: Record<string, ReactNode> = {
    calendar: (
      <>
        <rect x="3" y="5" width="18" height="16" rx="2" />
        <path d="M16 3v4M8 3v4M3 10h18" />
      </>
    ),
    chevronLeft: <path d="m15 18-6-6 6-6" />,
    chevronRight: <path d="m9 18 6-6-6-6" />,
    settings: (
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06a1.7 1.7 0 0 0-1.88-.34 1.7 1.7 0 0 0-1.03 1.56V21h-4v-.09A1.7 1.7 0 0 0 9 19.36a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.63 15 1.7 1.7 0 0 0 3.08 14H3v-4h.09A1.7 1.7 0 0 0 4.64 9a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.63h.01A1.7 1.7 0 0 0 10 3.08V3h4v.09A1.7 1.7 0 0 0 15 4.64a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.37 9v.01A1.7 1.7 0 0 0 20.92 10H21v4h-.09A1.7 1.7 0 0 0 19.4 15Z" />
      </>
    ),
    users: (
      <>
        <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
        <circle cx="9" cy="7" r="4" />
        <path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
      </>
    ),
    alert: (
      <>
        <path d="M10.3 2.9 1.8 17a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 2.9a2 2 0 0 0-3.4 0Z" />
        <path d="M12 9v4M12 17h.01" />
      </>
    ),
    search: (
      <>
        <circle cx="11" cy="11" r="8" />
        <path d="m21 21-4.35-4.35" />
      </>
    ),
    close: <path d="M18 6 6 18M6 6l12 12" />,
    sliders: (
      <>
        <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3" />
        <path d="M1 14h6M9 8h6M17 16h6" />
      </>
    ),
    logout: (
      <>
        <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
        <path d="m16 17 5-5-5-5M21 12H9" />
      </>
    ),
  };

  return (
    <svg
      aria-hidden="true"
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name]}
    </svg>
  );
}

function addDays(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function gridRange(month: string, weekStartsOn: 0 | 1 | 6) {
  const first = new Date(`${month}T00:00:00Z`);
  const startOffset = (first.getUTCDay() - weekStartsOn + 7) % 7;
  const start = addDays(month, -startOffset);
  return { start, end: addDays(start, 41) };
}

function weekStart(date: string, weekStartsOn: 0 | 1 | 6): string {
  const value = new Date(`${date}T00:00:00Z`);
  const offset = (value.getUTCDay() - weekStartsOn + 7) % 7;
  return addDays(date, -offset);
}

function moveMonth(month: string, amount: number): string {
  const date = new Date(`${month}T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + amount);
  return date.toISOString().slice(0, 7) + "-01";
}

function monthLabel(month: string): string {
  return new Intl.DateTimeFormat("en", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${month}T00:00:00Z`));
}

function dateLabel(date: string): string {
  return new Intl.DateTimeFormat("en", {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));
}

function requestDays(event: CalendarEvent): number {
  return (
    (Date.parse(`${event.endDate}T00:00:00Z`) -
      Date.parse(`${event.startDate}T00:00:00Z`)) /
      86_400_000 +
    1
  );
}

function requestKindLabel(event: CalendarEvent): string {
  return event.requestKind === "excuse" ? "Excuse" : "Leave";
}

function excuseMinutes(event: CalendarEvent): number | null {
  if (!event.startTime || !event.endTime) return null;
  const [startHours = 0, startMinutes = 0] = event.startTime
    .split(":")
    .map(Number);
  const [endHours = 0, endMinutes = 0] = event.endTime.split(":").map(Number);
  const minutes = endHours * 60 + endMinutes - (startHours * 60 + startMinutes);
  return minutes > 0 ? minutes : null;
}

function durationLabel(minutes: number | null): string {
  if (minutes === null) return "Duration not supplied";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return `${hours} ${hours === 1 ? "hour" : "hours"}${remainder ? ` ${remainder} min` : ""}`;
}

function calendarDecisionLabel(event: CalendarEvent): string {
  switch (event.decisionState) {
    case "supervisor_approved":
      return "Supervisor checked · Awaiting HR";
    case "hr_approved":
      return "HR checked · Awaiting medical director";
    case "director_approved":
      return "Medical director approved";
    case "awaiting_supervisor":
      return "Awaiting direct supervisor";
    case "awaiting_decision":
      return "Awaiting decision";
    default:
      return event.decisionState.replaceAll("_", " ");
  }
}

function eventOccursOn(event: CalendarEvent, date: string): boolean {
  if (event.requestKind === "excuse") {
    return event.startDate === date;
  }
  if (event.annualLeaveDates.length > 0) {
    return event.annualLeaveDates.includes(date);
  }
  if (event.scheduleStatus === "linked") {
    return event.scheduledShifts.some((shift) => shift.date === date);
  }
  if (
    event.requestKind === "leave" &&
    new Date(`${date}T00:00:00Z`).getUTCDay() === 5
  ) {
    return false;
  }
  return event.startDate <= date && event.endDate >= date;
}

function eventOccursInRange(
  event: CalendarEvent,
  start: string,
  end: string,
): boolean {
  if (event.requestKind === "excuse") {
    return event.startDate >= start && event.startDate <= end;
  }
  if (event.annualLeaveDates.length > 0) {
    return event.annualLeaveDates.some((date) => date >= start && date <= end);
  }
  if (event.scheduleStatus === "linked") {
    return event.scheduledShifts.some(
      (shift) => shift.date >= start && shift.date <= end,
    );
  }
  if (event.requestKind === "leave") {
    let cursor = event.startDate > start ? event.startDate : start;
    const lastDate = event.endDate < end ? event.endDate : end;
    while (cursor <= lastDate) {
      if (new Date(`${cursor}T00:00:00Z`).getUTCDay() !== 5) return true;
      cursor = addDays(cursor, 1);
    }
    return false;
  }
  return event.startDate <= end && event.endDate >= start;
}

function isOffScheduleExcuse(event: CalendarEvent, date: string): boolean {
  return (
    event.requestKind === "excuse" &&
    event.departmentCode === "doctors" &&
    event.scheduleStatus === "linked" &&
    !event.scheduledShifts.some((shift) => shift.date === date)
  );
}

function eventAffectsCoverageOn(event: CalendarEvent, date: string): boolean {
  return eventOccursOn(event, date) && !isOffScheduleExcuse(event, date);
}

function scheduledShiftOn(event: CalendarEvent, date: string) {
  return event.scheduledShifts.find((shift) => shift.date === date);
}

function cloneSettings(settings: CalendarSettings): CalendarSettingsUpdate {
  return {
    general: { ...settings.general },
    categories: settings.categories.map((category) => ({ ...category })),
    departmentLimits: settings.departmentLimits.map((limit) => ({ ...limit })),
    doctorSchedules: settings.doctorSchedules.map((doctor) => ({
      ...doctor,
      entries: doctor.entries.map((entry) => ({ ...entry })),
    })),
  };
}

export function CalendarWorkspace({
  initialEvents,
  initialMonth,
  initialSettings,
  initialSettingsTab,
  today,
  currentUser,
  openSettingsOnLoad = false,
  settingsPage = false,
}: CalendarWorkspaceProps) {
  const router = useRouter();
  const showsCapacityDashboard = roleCanViewCapacityDashboard(currentUser.role);
  const [month, setMonth] = useState(initialMonth);
  const requestedMonth = useRef(initialMonth);
  const monthLoadSequence = useRef(0);
  const [eventCache] = useState(() => {
    const cache = createCalendarEventCache();
    const initialRange = gridRange(
      initialMonth,
      initialSettings.general.weekStartsOn,
    );
    if (!settingsPage)
      cache.remember(
        `${initialRange.start}:${initialRange.end}`,
        initialEvents,
      );
    return cache;
  });
  const [events, setEvents] = useState(initialEvents);
  const [settings, setSettings] = useState(initialSettings);
  const [draftSettings, setDraftSettings] = useState(() =>
    cloneSettings(initialSettings),
  );
  const [departmentFilter, setDepartmentFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [requestKindFilter, setRequestKindFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [calendarView, setCalendarView] = useState<"month" | "agenda">("month");
  const [agendaDate, setAgendaDate] = useState(today);
  const [departmentsExpanded, setDepartmentsExpanded] = useState(false);
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(
    null,
  );
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(
    currentUser.role === "director" && (openSettingsOnLoad || settingsPage),
  );
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(
    initialSettingsTab ?? "general",
  );
  const [selectedDoctorCode, setSelectedDoctorCode] = useState(
    initialSettings.doctorSchedules[0]?.code ?? "",
  );
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [creatingCategory, setCreatingCategory] = useState(false);
  const [creatingDepartment, setCreatingDepartment] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const sequence = monthLoadSequence;
    const clear = () => eventCache.clear();
    window.addEventListener("focus", clear);
    return () => {
      window.removeEventListener("focus", clear);
      eventCache.clear();
      sequence.current++;
    };
  }, [eventCache]);

  useEffect(() => {
    const mobileCalendar = window.matchMedia("(max-width: 720px)");
    const syncResponsiveView = () => {
      setCalendarView(mobileCalendar.matches ? "agenda" : "month");
    };

    syncResponsiveView();
    mobileCalendar.addEventListener("change", syncResponsiveView);
    return () =>
      mobileCalendar.removeEventListener("change", syncResponsiveView);
  }, []);

  const range = useMemo(
    () => gridRange(month, settings.general.weekStartsOn),
    [month, settings.general.weekStartsOn],
  );
  const days = useMemo(
    () => Array.from({ length: 42 }, (_, index) => addDays(range.start, index)),
    [range.start],
  );
  const displayedWeekdays = useMemo(() => {
    const start = settings.general.weekStartsOn;
    return [...weekdayNames.slice(start), ...weekdayNames.slice(0, start)];
  }, [settings.general.weekStartsOn]);
  const filteredEvents = useMemo(() => {
    const query = search.trim().toLowerCase();
    return events.filter(
      (event) =>
        (departmentFilter === "all" ||
          event.departmentCode === departmentFilter) &&
        (categoryFilter === "all" || event.categoryCode === categoryFilter) &&
        (requestKindFilter === "all" ||
          event.requestKind === requestKindFilter) &&
        (!query ||
          event.employeeName.toLowerCase().includes(query) ||
          event.departmentName.toLowerCase().includes(query)),
    );
  }, [categoryFilter, departmentFilter, events, requestKindFilter, search]);

  const capacityEvents = useMemo(
    () =>
      events.filter(
        (event) =>
          event.status === "approved" ||
          (settings.general.countPendingTowardLimits &&
            event.status === "pending"),
      ),
    [events, settings.general.countPendingTowardLimits],
  );

  const alerts = useMemo(() => {
    const result: Array<{
      date: string;
      label: string;
      level: "limit" | "warning";
    }> = [];
    for (const day of days) {
      const dayEvents = capacityEvents.filter((event) =>
        eventAffectsCoverageOn(event, day),
      );
      for (const limit of settings.departmentLimits) {
        const count = dayEvents.filter(
          (event) => event.departmentCode === limit.departmentCode,
        ).length;
        if (count >= limit.warningAt) {
          const department = settings.departments.find(
            (item) => item.code === limit.departmentCode,
          );
          result.push({
            date: day,
            label: `${department?.name ?? limit.departmentCode}: ${count}/${limit.maxAwayPerDay} away`,
            level: count >= limit.maxAwayPerDay ? "limit" : "warning",
          });
        }
      }
      for (const category of settings.categories) {
        const count = dayEvents.filter(
          (event) => event.categoryCode === category.code,
        ).length;
        if (count >= category.maxAwayPerDay) {
          result.push({
            date: day,
            label: `${category.name}: ${count}/${category.maxAwayPerDay}`,
            level: "limit",
          });
        }
      }
    }

    for (const event of capacityEvents) {
      const category = settings.categories.find(
        (item) => item.code === event.categoryCode,
      );
      const duration = requestDays(event);
      if (category && duration > category.maxDaysPerRequest) {
        result.push({
          date: event.startDate,
          label: `${category.name}: ${duration}-day request exceeds ${category.maxDaysPerRequest}-day guide`,
          level: "warning",
        });
      }
    }
    return result;
  }, [capacityEvents, days, settings]);

  const upcoming = useMemo(
    () =>
      [...events]
        .filter(
          (event) => event.endDate >= today && event.status !== "cancelled",
        )
        .sort((a, b) => a.startDate.localeCompare(b.startDate))
        .slice(0, 5),
    [events, today],
  );
  const todayRequests = capacityEvents.filter((event) =>
    eventOccursOn(event, today),
  );
  const leaveToday = todayRequests.filter(
    (event) => event.requestKind === "leave",
  ).length;
  const excusesToday = todayRequests.filter(
    (event) => event.requestKind === "excuse",
  ).length;
  const pendingCount = events.filter((event) =>
    ["awaiting_decision", "awaiting_supervisor"].includes(event.decisionState),
  ).length;
  const supervisorApprovedCount = events.filter(
    (event) => event.decisionState === "supervisor_approved",
  ).length;
  const hrApprovedCount = events.filter(
    (event) => event.decisionState === "hr_approved",
  ).length;
  const monthEnd = addDays(moveMonth(month, 1), -1);
  const coverageDate = month.slice(0, 7) === today.slice(0, 7) ? today : month;
  const departmentStats = settings.departments.map((department) => {
    const limit = settings.departmentLimits.find(
      (item) => item.departmentCode === department.code,
    );
    const departmentTodayRequests = capacityEvents.filter(
      (event) =>
        event.departmentCode === department.code &&
        eventOccursOn(event, coverageDate),
    );
    const departmentCoverageRequests = departmentTodayRequests.filter((event) =>
      eventAffectsCoverageOn(event, coverageDate),
    );
    const leaveToday = departmentTodayRequests.filter(
      (event) => event.requestKind === "leave",
    ).length;
    const excusesToday = departmentTodayRequests.filter(
      (event) => event.requestKind === "excuse",
    ).length;
    const monthRequests = capacityEvents.filter(
      (event) =>
        event.departmentCode === department.code &&
        eventOccursInRange(event, month, monthEnd),
    ).length;
    const staffCount = limit?.staffCount ?? 0;

    return {
      ...department,
      awayToday: departmentCoverageRequests.length,
      available: Math.max(staffCount - departmentCoverageRequests.length, 0),
      color: limit?.color ?? "#64748b",
      excusesToday,
      leaveToday,
      monthRequests,
      staffCount,
    };
  });
  const selectedDayRequests = selectedDay
    ? capacityEvents.filter((event) => eventOccursOn(event, selectedDay))
    : [];
  const selectedDayLeaveCount = selectedDayRequests.filter(
    (event) => event.requestKind === "leave",
  ).length;
  const selectedDayExcuseCount = selectedDayRequests.filter(
    (event) => event.requestKind === "excuse",
  ).length;
  const agendaWeekStart = useMemo(
    () => weekStart(agendaDate, settings.general.weekStartsOn),
    [agendaDate, settings.general.weekStartsOn],
  );
  const agendaWeekDays = useMemo(
    () =>
      Array.from({ length: 7 }, (_, index) => addDays(agendaWeekStart, index)),
    [agendaWeekStart],
  );
  const agendaEvents = useMemo(
    () =>
      filteredEvents
        .filter((event) => eventOccursOn(event, agendaDate))
        .sort((left, right) => {
          if (left.requestKind !== right.requestKind) {
            return left.requestKind === "excuse" ? -1 : 1;
          }
          if (left.requestKind === "excuse") {
            return (left.startTime ?? "").localeCompare(right.startTime ?? "");
          }
          return left.employeeName.localeCompare(right.employeeName, "en");
        }),
    [agendaDate, filteredEvents],
  );
  const agendaLeaveCount = agendaEvents.filter(
    (event) => event.requestKind === "leave",
  ).length;
  const agendaExcuseCount = agendaEvents.filter(
    (event) => event.requestKind === "excuse",
  ).length;

  async function loadMonth(nextMonth: string, force = false) {
    const loadId = ++monthLoadSequence.current;
    requestedMonth.current = nextMonth;
    const nextRange = gridRange(nextMonth, settings.general.weekStartsOn);
    const key = `${nextRange.start}:${nextRange.end}`;
    if (force) eventCache.clear();
    const cached = eventCache.get(key);
    if (cached) {
      setEvents(cached);
      setMonth(nextMonth);
      setLoading(false);
      setNotice("");
      return true;
    }
    setLoading(true);
    setNotice("");
    try {
      const nextEvents = await eventCache.load(key, async () => {
        const response = await fetch(
          `/api/v1/calendar?start=${nextRange.start}&end=${nextRange.end}`,
          { cache: "no-store", credentials: "same-origin" },
        );
        if (response.status === 401 || response.status === 403) {
          eventCache.clear();
          router.refresh();
          throw new Error("Your access changed. Rechecking your session...");
        }
        if (!response.ok) throw new Error("Calendar data could not be loaded");
        const payload = (await response.json()) as {
          data: { events: CalendarEvent[] };
        };
        return payload.data.events;
      });
      if (loadId !== monthLoadSequence.current) return false;
      setEvents(nextEvents);
      setMonth(nextMonth);
      return true;
    } catch (error) {
      if (loadId === monthLoadSequence.current) {
        requestedMonth.current = month;
        setNotice(
          error instanceof Error ? error.message : "Calendar load failed",
        );
      }
      return false;
    } finally {
      if (loadId === monthLoadSequence.current) setLoading(false);
    }
  }

  async function selectAgendaDate(nextDate: string) {
    const nextMonth = `${nextDate.slice(0, 7)}-01`;
    if (nextMonth !== month) {
      if (!(await loadMonth(nextMonth))) return;
    }
    setAgendaDate(nextDate);
  }

  function openSettings() {
    if (!settingsPage) {
      router.push("/settings");
      return;
    }
    setDraftSettings(cloneSettings(settings));
    setSettingsOpen(true);
    setNotice("");
  }

  function categoryCreated(category: LeaveCategory) {
    eventCache.clear();
    setSettings((current) => ({
      ...current,
      categories: [
        ...current.categories.filter((item) => item.code !== category.code),
        category,
      ],
    }));
    setDraftSettings((current) => ({
      ...current,
      categories: [
        ...current.categories.filter((item) => item.code !== category.code),
        category,
      ],
    }));
  }

  function departmentCreated(department: CreatedDepartment) {
    eventCache.clear();
    const mergeLimits = (
      current: CalendarSettingsUpdate,
    ): CalendarSettingsUpdate["departmentLimits"] => [
      ...current.departmentLimits.filter(
        (item) => item.departmentCode !== department.code,
      ),
      {
        departmentCode: department.code,
        color: department.color,
        staffCount: department.staffCount,
        maxAwayPerDay: department.maxAwayPerDay,
        warningAt: department.warningAt,
      },
    ];
    setSettings((current) => ({
      ...current,
      departments: [
        ...current.departments.filter((item) => item.code !== department.code),
        { code: department.code, name: department.name },
      ].sort((a, b) => a.name.localeCompare(b.name)),
      departmentLimits: mergeLimits(current),
    }));
    setDraftSettings((current) => ({
      ...current,
      departmentLimits: mergeLimits(current),
    }));
  }

  async function saveSettings() {
    setSaving(true);
    setNotice("");
    try {
      const response = await fetch("/api/v1/settings/calendar", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draftSettings),
      });
      const payload = (await response.json()) as {
        data?: CalendarSettings;
        error?: { message: string };
      };
      if (!response.ok || !payload.data) {
        throw new Error(
          payload.error?.message ?? "Settings could not be saved",
        );
      }
      setSettings(payload.data);
      eventCache.clear();
      if (settingsPage) {
        setDraftSettings(cloneSettings(payload.data));
        setNotice("Settings saved");
        return;
      }
      const refreshedRange = gridRange(
        month,
        payload.data.general.weekStartsOn,
      );
      const calendarResponse = await fetch(
        `/api/v1/calendar?start=${refreshedRange.start}&end=${refreshedRange.end}`,
      );
      if (!calendarResponse.ok) {
        throw new Error("Settings saved, but calendar refresh failed");
      }
      const calendarPayload = (await calendarResponse.json()) as {
        data: { events: CalendarEvent[] };
      };
      setEvents(calendarPayload.data.events);
      setDraftSettings(cloneSettings(payload.data));
      if (!settingsPage) setSettingsOpen(false);
      setNotice("Settings saved");
    } catch (error) {
      setNotice(
        error instanceof Error ? error.message : "Settings save failed",
      );
    } finally {
      setSaving(false);
    }
  }

  async function refreshDirectory() {
    eventCache.clear();
    const settingsResponse = await fetch("/api/v1/settings/calendar", {
      cache: "no-store",
      credentials: "same-origin",
    });
    const settingsPayload = (await settingsResponse.json()) as {
      data?: CalendarSettings;
      error?: { message?: string };
    };
    if (!settingsResponse.ok || !settingsPayload.data) {
      throw new Error(
        settingsPayload.error?.message ??
          "The employee directory was saved, but calendar settings could not be refreshed.",
      );
    }

    const refreshedSettings = settingsPayload.data;
    const refreshedRange = gridRange(
      month,
      refreshedSettings.general.weekStartsOn,
    );
    const calendarResponse = await fetch(
      `/api/v1/calendar?start=${refreshedRange.start}&end=${refreshedRange.end}`,
      { cache: "no-store", credentials: "same-origin" },
    );
    const calendarPayload = (await calendarResponse.json()) as {
      data?: { events: CalendarEvent[] };
      error?: { message?: string };
    };
    if (!calendarResponse.ok || !calendarPayload.data) {
      throw new Error(
        calendarPayload.error?.message ??
          "The employee directory was saved, but calendar events could not be refreshed.",
      );
    }

    setSettings(refreshedSettings);
    setEvents(calendarPayload.data.events);
    setDraftSettings((current) => ({
      ...current,
      departmentLimits: refreshedSettings.departmentLimits.map((limit) => {
        const existing = current.departmentLimits.find(
          (item) => item.departmentCode === limit.departmentCode,
        );
        return existing ? { ...existing, staffCount: limit.staffCount } : limit;
      }),
      doctorSchedules: refreshedSettings.doctorSchedules.map(
        (serverDoctor) =>
          current.doctorSchedules.find(
            (doctor) => doctor.code === serverDoctor.code,
          ) ?? serverDoctor,
      ),
    }));
    setSelectedDoctorCode((current) =>
      refreshedSettings.doctorSchedules.some(
        (doctor) => doctor.code === current,
      )
        ? current
        : (refreshedSettings.doctorSchedules[0]?.code ?? ""),
    );
  }

  function updateDoctor(
    doctorCode: string,
    update: (doctor: DoctorScheduleSetting) => DoctorScheduleSetting,
  ) {
    setDraftSettings((current) => ({
      ...current,
      doctorSchedules: current.doctorSchedules.map((doctor) =>
        doctor.code === doctorCode ? update(doctor) : doctor,
      ),
    }));
  }

  function toggleDoctorDay(
    doctorCode: string,
    weekday: number,
    enabled: boolean,
  ) {
    updateDoctor(doctorCode, (doctor) => ({
      ...doctor,
      entries: enabled
        ? [
            ...doctor.entries,
            {
              clinics: "TBD",
              recurrence: "weekly" as const,
              timeLabel: null,
              weekday,
            },
          ].sort((left, right) => left.weekday - right.weekday)
        : doctor.entries.filter((entry) => entry.weekday !== weekday),
    }));
  }

  function updateDoctorEntry(
    doctorCode: string,
    weekday: number,
    update: (entry: DoctorScheduleEntry) => DoctorScheduleEntry,
  ) {
    updateDoctor(doctorCode, (doctor) => ({
      ...doctor,
      entries: doctor.entries.map((entry) =>
        entry.weekday === weekday ? update(entry) : entry,
      ),
    }));
  }

  const selectedDoctor =
    draftSettings.doctorSchedules.find(
      (doctor) => doctor.code === selectedDoctorCode,
    ) ?? draftSettings.doctorSchedules[0];

  return (
    <div className={`app-frame${settingsPage ? " settings-page-frame" : ""}`}>
      <SecureSidebar
        active={settingsOpen ? "settings" : "calendar"}
        clinicName={settings.general.clinicName}
        onOpenSettings={openSettings}
        user={{
          id: currentUser.id,
          email: currentUser.email,
          name: currentUser.displayName,
          role: currentUser.role,
          mustChangePassword: currentUser.mustChangePassword,
        }}
      />

      {!settingsPage && (
        <main className="workspace" id="workspace-content" tabIndex={-1}>
          {currentUser.role === "hr_manager" ||
          currentUser.role === "director" ? (
            <SubmissionNotice scope={`${currentUser.id}:${currentUser.role}`} />
          ) : null}
          <header className="topbar">
            <div>
              <p className="page-kicker">Daily work</p>
              <h1>Team availability calendar</h1>
              <p className="workspace-description">
                Plan coverage, see who is away and spot upcoming gaps.
              </p>
            </div>
            <div className="topbar-actions">
              <label className="search-field">
                <Icon name="search" />
                <span className="sr-only">Search employees</span>
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search team"
                />
              </label>
              {currentUser.role === "director" && (
                <button
                  className="settings-button"
                  type="button"
                  onClick={openSettings}
                >
                  <Icon name="settings" />
                  <span>Settings</span>
                </button>
              )}
            </div>
          </header>

          {notice && (
            <div className="notice" role="status">
              {notice}
            </div>
          )}

          {currentUser.role === "manager" &&
            settings.departments.length === 0 && (
              <div className="notice" role="status">
                No supervised departments have been assigned to your account.
                Ask a Medical Director to assign your department coverage in
                Settings.
              </div>
            )}

          <section
            className={`overview-strip${showsCapacityDashboard ? "" : " limited"}`}
            aria-label="Calendar summary"
          >
            <article>
              <span className="metric-icon blue">
                <Icon name="users" />
              </span>
              <div>
                <small>Requests today</small>
                <strong>{todayRequests.length}</strong>
              </div>
              <span className="metric-note">
                {leaveToday} leave · {excusesToday} excuse
                {excusesToday === 1 ? "" : "s"}
              </span>
            </article>
            <article>
              <span className="metric-icon amber">
                <Icon name="calendar" />
              </span>
              <div>
                <small>Awaiting supervisor</small>
                <strong>{pendingCount}</strong>
              </div>
              <span className="metric-note">Needs attention</span>
            </article>
            <article>
              <span className="metric-icon indigo">
                <Icon name="users" />
              </span>
              <div>
                <small>Supervisor checked</small>
                <strong>{supervisorApprovedCount}</strong>
              </div>
              <span className="metric-note">Awaiting HR</span>
            </article>
            <article>
              <span className="metric-icon indigo">
                <Icon name="users" />
              </span>
              <div>
                <small>HR checked</small>
                <strong>{hrApprovedCount}</strong>
              </div>
              <span className="metric-note">Awaiting medical director</span>
            </article>
            {showsCapacityDashboard && (
              <article>
                <span className="metric-icon rose">
                  <Icon name="alert" />
                </span>
                <div>
                  <small>Capacity alerts</small>
                  <strong>
                    {alerts.filter((alert) => alert.level === "limit").length}
                  </strong>
                </div>
                <span className="metric-note">In this view</span>
              </article>
            )}
          </section>

          {showsCapacityDashboard && (
            <section
              className="department-overview"
              aria-labelledby="coverage-title"
            >
              <div className="section-heading-row">
                <div>
                  <p className="page-kicker">Live staffing</p>
                  <h2 id="coverage-title">Department coverage at a glance</h2>
                </div>
                <span>
                  {coverageDate === today ? "Today" : "Month opening"} ·{" "}
                  {dateLabel(coverageDate)}
                </span>
              </div>
              <div
                className={`department-cards${departmentsExpanded ? " expanded" : ""}`}
              >
                {departmentStats.map((department) => (
                  <button
                    aria-pressed={departmentFilter === department.code}
                    className={`department-card${departmentFilter === department.code ? " active" : ""}`}
                    key={department.code}
                    onClick={() =>
                      setDepartmentFilter((current) =>
                        current === department.code ? "all" : department.code,
                      )
                    }
                    style={
                      {
                        "--department-color": department.color,
                      } as CSSProperties
                    }
                    type="button"
                  >
                    <div className="department-card-heading">
                      <span className="department-color-dot" />
                      <strong>{department.name}</strong>
                    </div>
                    <div className="department-numbers">
                      <strong>{department.awayToday}</strong>
                      <span>requests</span>
                      <b>{department.available}</b>
                      <span>available</span>
                    </div>
                    <div className="department-kind-split">
                      <span className="leave">
                        <b>{department.leaveToday}</b> leave req.
                      </span>
                      <span className="excuse">
                        <b>{department.excusesToday}</b> excuse req.
                      </span>
                    </div>
                    <div className="staff-progress" aria-hidden="true">
                      <i
                        style={{
                          width: `${
                            department.staffCount > 0
                              ? Math.min(
                                  (department.available /
                                    department.staffCount) *
                                    100,
                                  100,
                                )
                              : 0
                          }%`,
                        }}
                      />
                    </div>
                    <small>
                      {department.staffCount} staff · {department.monthRequests}{" "}
                      {department.monthRequests === 1 ? "request" : "requests"}{" "}
                      this month
                    </small>
                  </button>
                ))}
              </div>
              {departmentStats.length > 4 ? (
                <button
                  aria-expanded={departmentsExpanded}
                  className="departments-toggle"
                  onClick={() => setDepartmentsExpanded((current) => !current)}
                  type="button"
                >
                  {departmentsExpanded
                    ? "Show fewer departments"
                    : `Show all ${departmentStats.length} departments`}
                </button>
              ) : null}
            </section>
          )}

          <div className="calendar-layout">
            <section className="calendar-card" aria-busy={loading}>
              <div className="calendar-toolbar">
                <div className="month-navigation">
                  <button
                    type="button"
                    onClick={() => {
                      const nextMonth = moveMonth(requestedMonth.current, -1);
                      void loadMonth(nextMonth).then((loaded) => {
                        if (loaded) setAgendaDate(nextMonth);
                      });
                    }}
                    aria-label="Previous month"
                  >
                    <Icon name="chevronLeft" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const nextMonth = moveMonth(requestedMonth.current, 1);
                      void loadMonth(nextMonth).then((loaded) => {
                        if (loaded) setAgendaDate(nextMonth);
                      });
                    }}
                    aria-label="Next month"
                  >
                    <Icon name="chevronRight" />
                  </button>
                  <h2>{monthLabel(month)}</h2>
                  <button
                    className="today-button"
                    type="button"
                    onClick={() => {
                      void loadMonth(`${today.slice(0, 7)}-01`).then(
                        (loaded) => {
                          if (loaded) setAgendaDate(today);
                        },
                      );
                    }}
                  >
                    Today
                  </button>
                </div>
                <div className="calendar-toolbar-actions">
                  <button
                    className="secondary-button calendar-refresh"
                    type="button"
                    disabled={loading}
                    onClick={() => void loadMonth(month, true)}
                  >
                    {loading ? "Updating..." : "Refresh"}
                  </button>
                  <div
                    aria-label="Calendar view"
                    className="calendar-view-switch"
                    role="group"
                  >
                    <button
                      className={calendarView === "month" ? "active" : ""}
                      onClick={() => setCalendarView("month")}
                      type="button"
                    >
                      Month
                    </button>
                    <button
                      className={calendarView === "agenda" ? "active" : ""}
                      onClick={() => setCalendarView("agenda")}
                      type="button"
                    >
                      Agenda
                    </button>
                  </div>
                  <div className="filters">
                    <select
                      value={departmentFilter}
                      onChange={(event) =>
                        setDepartmentFilter(event.target.value)
                      }
                      aria-label="Filter department"
                    >
                      <option value="all">All departments</option>
                      {settings.departments.map((department) => (
                        <option key={department.code} value={department.code}>
                          {department.name}
                        </option>
                      ))}
                    </select>
                    <select
                      className="request-kind-filter"
                      value={requestKindFilter}
                      onChange={(event) =>
                        setRequestKindFilter(event.target.value)
                      }
                      aria-label="Filter request type"
                    >
                      <option value="all">All request types</option>
                      <option value="leave">Leave</option>
                      <option value="excuse">Excuse</option>
                    </select>
                    <select
                      value={categoryFilter}
                      onChange={(event) =>
                        setCategoryFilter(event.target.value)
                      }
                      aria-label="Filter category"
                    >
                      <option value="all">All categories</option>
                      {settings.categories
                        .filter((category) => category.isActive)
                        .map((category) => (
                          <option key={category.code} value={category.code}>
                            {category.name}
                          </option>
                        ))}
                    </select>
                  </div>
                </div>
              </div>

              {calendarView === "month" ? (
                <div
                  className={`month-grid${settings.general.compactEvents ? " compact" : ""}`}
                >
                  {displayedWeekdays.map((weekday) => (
                    <div
                      className={`weekday${weekday === "Fri" && settings.general.highlightFriday ? " friday" : ""}`}
                      key={weekday}
                    >
                      {weekday}
                    </div>
                  ))}
                  {days.map((day) => {
                    const dayEvents = filteredEvents.filter((event) =>
                      eventOccursOn(event, day),
                    );
                    const dayCapacityRequests = capacityEvents.filter((event) =>
                      eventOccursOn(event, day),
                    );
                    const dayCoverageEvents = dayCapacityRequests.filter(
                      (event) => eventAffectsCoverageOn(event, day),
                    );
                    const dayLeaveCount = dayCapacityRequests.filter(
                      (event) => event.requestKind === "leave",
                    ).length;
                    const dayExcuseCount = dayCapacityRequests.filter(
                      (event) => event.requestKind === "excuse",
                    ).length;
                    const date = new Date(`${day}T00:00:00Z`);
                    const outsideMonth = day.slice(0, 7) !== month.slice(0, 7);
                    const isFriday =
                      date.getUTCDay() === 5 &&
                      settings.general.highlightFriday;
                    const dayAlerts = alerts.filter(
                      (alert) => alert.date === day,
                    );
                    const dayDepartmentCounts = settings.departments
                      .map((department) => {
                        const count = dayCoverageEvents.filter(
                          (event) => event.departmentCode === department.code,
                        ).length;
                        const limit = settings.departmentLimits.find(
                          (item) => item.departmentCode === department.code,
                        );
                        return {
                          code: department.code,
                          color: limit?.color ?? "#64748b",
                          count,
                          name: department.name,
                        };
                      })
                      .filter((department) => department.count > 0);
                    return (
                      <div
                        className={`calendar-day${outsideMonth ? " outside" : ""}${isFriday ? " friday" : ""}${day === today ? " today" : ""}`}
                        key={day}
                      >
                        <div className="day-heading">
                          <time dateTime={day}>{date.getUTCDate()}</time>
                          <span className="day-heading-meta">
                            {dayAlerts.some(
                              (alert) => alert.level === "limit",
                            ) && (
                              <span
                                className="capacity-dot"
                                title="Capacity limit reached"
                              />
                            )}
                          </span>
                          {dayEvents.length > 0 ? (
                            <span className="mobile-day-total">
                              {dayEvents.length}
                            </span>
                          ) : null}
                        </div>
                        <button
                          aria-label={`Open agenda for ${dateLabel(day)}`}
                          className="calendar-day-open"
                          onClick={() => {
                            setAgendaDate(day);
                            setCalendarView("agenda");
                          }}
                          type="button"
                        />
                        {(dayLeaveCount > 0 || dayExcuseCount > 0) && (
                          <div
                            className="day-kind-counts"
                            aria-label={`${dayLeaveCount} leave requests and ${dayExcuseCount} excuse requests`}
                          >
                            {dayLeaveCount > 0 && (
                              <span className="leave">
                                Leave <b>{dayLeaveCount}</b>
                              </span>
                            )}
                            {dayExcuseCount > 0 && (
                              <span className="excuse">
                                Excuse <b>{dayExcuseCount}</b>
                              </span>
                            )}
                          </div>
                        )}
                        {dayDepartmentCounts.length > 0 && (
                          <div className="day-department-counts">
                            {dayDepartmentCounts.map((department) => (
                              <span
                                key={department.code}
                                title={`${department.name}: ${department.count} away`}
                                style={
                                  {
                                    "--department-color": department.color,
                                  } as CSSProperties
                                }
                              >
                                <i />
                                {departmentShortLabels[department.code] ??
                                  department.name.slice(0, 3)}{" "}
                                <b>{department.count}</b>
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="day-events">
                          {dayEvents
                            .slice(0, settings.general.compactEvents ? 4 : 3)
                            .map((event) => {
                              const shift = scheduledShiftOn(event, day);
                              const offSchedule = isOffScheduleExcuse(
                                event,
                                day,
                              );
                              const clinicLabel = shift
                                ? `Clinic${shift.clinics.includes(",") ? "s" : ""} ${shift.clinics}`
                                : "";
                              return (
                                <button
                                  type="button"
                                  className={`calendar-event ${event.status} ${event.requestKind}${offSchedule ? " off-schedule" : ""}`}
                                  key={`${event.id}-${day}`}
                                  onClick={() => setSelectedEvent(event)}
                                  style={
                                    {
                                      "--event-color": event.categoryColor,
                                      "--department-color":
                                        event.departmentColor,
                                    } as CSSProperties
                                  }
                                  title={`${event.employeeName} — ${requestKindLabel(event)}${event.requestKind === "excuse" && event.startTime ? ` — ${event.startTime}–${event.endTime}` : ` — ${event.categoryName}`}${clinicLabel ? ` — ${clinicLabel}` : ""}${offSchedule ? " — Off schedule" : ""}`}
                                >
                                  <span className="event-dot" />
                                  <span className="event-name">
                                    {event.employeeName}
                                  </span>
                                  {!settings.general.compactEvents && (
                                    <small>
                                      {event.requestKind === "excuse"
                                        ? `Excuse · ${event.startTime ?? "Time not supplied"}–${event.endTime ?? ""}`
                                        : `Leave · ${event.categoryName}`}
                                      {clinicLabel ? ` · ${clinicLabel}` : ""}
                                      {offSchedule ? " · Off schedule" : ""}
                                    </small>
                                  )}
                                </button>
                              );
                            })}
                          {dayEvents.length >
                            (settings.general.compactEvents ? 4 : 3) && (
                            <button
                              className="more-events"
                              type="button"
                              onClick={() => setSelectedDay(day)}
                            >
                              +
                              {dayEvents.length -
                                (settings.general.compactEvents ? 4 : 3)}{" "}
                              more
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <section className="calendar-agenda-view" aria-live="polite">
                  <div className="agenda-week-navigation">
                    <button
                      aria-label="Previous week"
                      onClick={() =>
                        void selectAgendaDate(addDays(agendaDate, -7))
                      }
                      type="button"
                    >
                      <Icon name="chevronLeft" />
                    </button>
                    <div className="agenda-week-days">
                      {agendaWeekDays.map((day) => {
                        const dayEventCount = filteredEvents.filter((event) =>
                          eventOccursOn(event, day),
                        ).length;
                        const value = new Date(`${day}T00:00:00Z`);
                        return (
                          <button
                            className={`${day === agendaDate ? "selected" : ""}${day === today ? " today" : ""}`}
                            key={day}
                            onClick={() => void selectAgendaDate(day)}
                            type="button"
                          >
                            <small>{weekdayNames[value.getUTCDay()]}</small>
                            <strong>{value.getUTCDate()}</strong>
                            <span aria-label={`${dayEventCount} requests`}>
                              {dayEventCount || ""}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                    <button
                      aria-label="Next week"
                      onClick={() =>
                        void selectAgendaDate(addDays(agendaDate, 7))
                      }
                      type="button"
                    >
                      <Icon name="chevronRight" />
                    </button>
                  </div>

                  <div className="agenda-day-heading">
                    <div>
                      <p className="page-kicker">Daily agenda</p>
                      <h3>{dateLabel(agendaDate)}</h3>
                    </div>
                    <div
                      className="day-drawer-counts"
                      aria-label="Request counts"
                    >
                      <span className="request-kind-badge leave">
                        Leave {agendaLeaveCount}
                      </span>
                      <span className="request-kind-badge excuse">
                        Excuse {agendaExcuseCount}
                      </span>
                    </div>
                  </div>

                  <div className="calendar-agenda-list">
                    {agendaEvents.length === 0 ? (
                      <div className="calendar-agenda-empty">
                        <Icon name="calendar" />
                        <strong>No requests on this date</strong>
                        <p>Select another day or change the active filters.</p>
                      </div>
                    ) : (
                      agendaEvents.map((event) => {
                        const shift = scheduledShiftOn(event, agendaDate);
                        const offSchedule = isOffScheduleExcuse(
                          event,
                          agendaDate,
                        );
                        return (
                          <button
                            className={`calendar-agenda-event ${event.requestKind}${offSchedule ? " off-schedule" : ""}`}
                            key={event.id}
                            onClick={() => setSelectedEvent(event)}
                            style={
                              {
                                "--event-color": event.categoryColor,
                                "--department-color": event.departmentColor,
                              } as CSSProperties
                            }
                            type="button"
                          >
                            <span className="agenda-event-date">
                              <strong>
                                {event.requestKind === "excuse"
                                  ? (event.startTime ?? "Time")
                                  : new Date(
                                      `${event.startDate}T00:00:00Z`,
                                    ).getUTCDate()}
                              </strong>
                              <small>
                                {event.requestKind === "excuse"
                                  ? (event.endTime ?? "")
                                  : new Intl.DateTimeFormat("en", {
                                      month: "short",
                                      timeZone: "UTC",
                                    }).format(
                                      new Date(`${event.startDate}T00:00:00Z`),
                                    )}
                              </small>
                            </span>
                            <span className="agenda-event-copy">
                              <strong>{event.employeeName}</strong>
                              <small>
                                {event.departmentName} ·{" "}
                                {requestKindLabel(event)}
                                {event.requestKind === "excuse" &&
                                event.startTime
                                  ? ` · ${event.startTime}–${event.endTime}`
                                  : ` · ${event.categoryName}`}
                                {shift ? ` · Clinic ${shift.clinics}` : ""}
                                {offSchedule ? " · Off schedule" : ""}
                              </small>
                            </span>
                            <span
                              className={`status-pill ${event.decisionState}`}
                            >
                              {calendarDecisionLabel(event)}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </section>
              )}
            </section>

            <aside className="director-panel">
              <div className="panel-heading">
                <div>
                  <p className="page-kicker">Calendar view</p>
                  <h2>Upcoming requests</h2>
                </div>
                <span>{upcoming.length}</span>
              </div>
              <div className="upcoming-list">
                {upcoming.length === 0 && (
                  <div className="empty-state">
                    <Icon name="calendar" />
                    <p>No upcoming requests in this view.</p>
                  </div>
                )}
                {upcoming.map((event) => (
                  <button
                    type="button"
                    className="upcoming-item"
                    key={event.id}
                    onClick={() => setSelectedEvent(event)}
                  >
                    <span
                      className="category-rail"
                      style={{ background: event.departmentColor }}
                    />
                    <span className="upcoming-date">
                      <b>
                        {new Date(`${event.startDate}T00:00:00Z`).getUTCDate()}
                      </b>
                      <small>
                        {new Intl.DateTimeFormat("en", {
                          month: "short",
                          timeZone: "UTC",
                        }).format(new Date(`${event.startDate}T00:00:00Z`))}
                      </small>
                    </span>
                    <span className="upcoming-copy">
                      <strong>{event.employeeName}</strong>
                      <small>
                        {event.departmentName} · {requestKindLabel(event)}
                        {event.requestKind === "excuse" && event.startTime
                          ? ` · ${event.startTime}–${event.endTime}`
                          : ` · ${event.categoryName}`}
                      </small>
                    </span>
                    <span className={`status-pill ${event.decisionState}`}>
                      {calendarDecisionLabel(event)}
                    </span>
                  </button>
                ))}
              </div>

              {showsCapacityDashboard && (
                <div className="capacity-section">
                  <div className="panel-heading compact-heading">
                    <div>
                      <p className="page-kicker">Staffing guardrails</p>
                      <h2>Capacity watch</h2>
                    </div>
                  </div>
                  {alerts.length === 0 ? (
                    <div className="healthy-state">
                      <span>✓</span>
                      <div>
                        <strong>Coverage looks healthy</strong>
                        <small>No limits reached in this view</small>
                      </div>
                    </div>
                  ) : (
                    alerts.slice(0, 4).map((alert, index) => (
                      <div
                        className={`alert-row ${alert.level}`}
                        key={`${alert.date}-${alert.label}-${index}`}
                      >
                        <Icon name="alert" />
                        <span>
                          <strong>{alert.label}</strong>
                          <small>{dateLabel(alert.date)}</small>
                        </span>
                      </div>
                    ))
                  )}
                </div>
              )}
            </aside>
          </div>
        </main>
      )}

      {selectedDay && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={() => setSelectedDay(null)}
        >
          <section
            className="detail-drawer day-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="day-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <button
              className="close-button"
              type="button"
              onClick={() => setSelectedDay(null)}
              aria-label="Close day agenda"
            >
              <Icon name="close" />
            </button>
            <p className="page-kicker">Day agenda</p>
            <h2 id="day-title">{dateLabel(selectedDay)}</h2>
            <p className="drawer-intro">
              Everyone away or stepping out on this date.
            </p>
            <div className="day-drawer-counts" aria-label="Request counts">
              <span className="request-kind-badge leave">
                Leave {selectedDayLeaveCount}
              </span>
              <span className="request-kind-badge excuse">
                Excuse {selectedDayExcuseCount}
              </span>
            </div>
            <div className="day-agenda-list">
              {filteredEvents
                .filter((event) => eventOccursOn(event, selectedDay))
                .sort((left, right) =>
                  left.requestKind === "excuse" &&
                  right.requestKind === "excuse"
                    ? (left.startTime ?? "").localeCompare(
                        right.startTime ?? "",
                      )
                    : left.requestKind.localeCompare(right.requestKind),
                )
                .map((event) => (
                  <button
                    type="button"
                    className="day-agenda-item"
                    key={event.id}
                    onClick={() => {
                      setSelectedDay(null);
                      setSelectedEvent(event);
                    }}
                  >
                    <span
                      className="agenda-color"
                      style={{ background: event.departmentColor }}
                    />
                    <span>
                      <strong>{event.employeeName}</strong>
                      <small>
                        {event.departmentName} · {requestKindLabel(event)}
                        {event.requestKind === "excuse" && event.startTime
                          ? ` · ${event.startTime}–${event.endTime}`
                          : ` · ${event.categoryName}`}
                        {isOffScheduleExcuse(event, selectedDay)
                          ? " · Off schedule"
                          : ""}
                      </small>
                    </span>
                    <span className={`status-pill ${event.decisionState}`}>
                      {calendarDecisionLabel(event)}
                    </span>
                  </button>
                ))}
            </div>
          </section>
        </div>
      )}

      {selectedEvent && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={() => setSelectedEvent(null)}
        >
          <section
            className="detail-drawer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="request-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <button
              className="close-button"
              type="button"
              onClick={() => setSelectedEvent(null)}
              aria-label="Close request details"
            >
              <Icon name="close" />
            </button>
            <div
              className="detail-color"
              style={{ background: selectedEvent.categoryColor }}
            />
            <p className="page-kicker">
              {requestKindLabel(selectedEvent)} request
            </p>
            <h2 id="request-title">{selectedEvent.employeeName}</h2>
            <span
              className={`status-pill large ${selectedEvent.decisionState}`}
            >
              {calendarDecisionLabel(selectedEvent)}
            </span>
            <dl className="detail-list">
              {selectedEvent.requestKind === "leave" && (
                <div>
                  <dt>Category</dt>
                  <dd>
                    <span
                      className="legend-dot"
                      style={{ background: selectedEvent.categoryColor }}
                    />
                    {selectedEvent.categoryName}
                  </dd>
                </div>
              )}
              <div>
                <dt>Department</dt>
                <dd>
                  <span
                    className="legend-dot"
                    style={{ background: selectedEvent.departmentColor }}
                  />
                  {selectedEvent.departmentName}
                </dd>
              </div>
              <div>
                <dt>
                  {selectedEvent.requestKind === "excuse"
                    ? "Excuse date"
                    : "Dates"}
                </dt>
                <dd>
                  {dateLabel(selectedEvent.startDate)}
                  {selectedEvent.endDate !== selectedEvent.startDate
                    ? ` – ${dateLabel(selectedEvent.endDate)}`
                    : ""}
                </dd>
              </div>
              {selectedEvent.requestKind === "leave" ? (
                <div>
                  <dt>Duration</dt>
                  <dd>
                    {requestDays(selectedEvent)}{" "}
                    {requestDays(selectedEvent) === 1 ? "day" : "days"}
                  </dd>
                </div>
              ) : (
                <>
                  <div>
                    <dt>Excuse hours</dt>
                    <dd>{durationLabel(excuseMinutes(selectedEvent))}</dd>
                  </div>
                  <div>
                    <dt>Time out</dt>
                    <dd>{selectedEvent.startTime ?? "Not supplied"}</dd>
                  </div>
                  <div>
                    <dt>Time in</dt>
                    <dd>{selectedEvent.endTime ?? "Not supplied"}</dd>
                  </div>
                </>
              )}
              {selectedEvent.annualLeaveDates.length > 0 && (
                <div>
                  <dt>Annual leave charged</dt>
                  <dd>
                    {selectedEvent.annualLeaveDates.length}{" "}
                    {selectedEvent.annualLeaveDates.length === 1
                      ? "workday"
                      : "workdays"}
                    {": "}
                    {selectedEvent.annualLeaveDates.map(dateLabel).join("; ")}
                  </dd>
                </div>
              )}
              {selectedEvent.scheduleStatus === "linked" && (
                <>
                  <div>
                    <dt>Matched doctor</dt>
                    <dd>{selectedEvent.scheduleDoctorName}</dd>
                  </div>
                  <div>
                    <dt>Specialty</dt>
                    <dd>{selectedEvent.scheduleSpecialty}</dd>
                  </div>
                  <div>
                    <dt>
                      {selectedEvent.requestKind === "excuse"
                        ? "Scheduled attendance"
                        : selectedEvent.annualLeaveDates.length > 0
                          ? "Current schedule projection"
                          : "Scheduled leave shifts"}
                    </dt>
                    <dd>
                      {selectedEvent.scheduledShifts.length === 0
                        ? "No scheduled attendance days in this calendar view"
                        : selectedEvent.scheduledShifts
                            .map((shift) => {
                              const clinic = `Clinic${shift.clinics.includes(",") ? "s" : ""} ${shift.clinics}`;
                              return `${dateLabel(shift.date)} — ${clinic}${shift.timeLabel ? ` (${shift.timeLabel})` : ""}`;
                            })
                            .join("; ")}
                    </dd>
                  </div>
                </>
              )}
              {selectedEvent.scheduleStatus === "unmatched" && (
                <div>
                  <dt>Doctor schedule</dt>
                  <dd className="schedule-unmatched">
                    No roster match. This request is temporarily shown on each
                    requested clinic workday.
                  </dd>
                </div>
              )}
              {isOffScheduleExcuse(selectedEvent, selectedEvent.startDate) && (
                <div>
                  <dt>Doctor schedule</dt>
                  <dd className="schedule-unmatched">
                    This excuse is on a day that is not in the doctor&apos;s
                    weekly schedule. It remains visible for review but does not
                    reduce scheduled coverage.
                  </dd>
                </div>
              )}
              {selectedEvent.scheduleStatus === "schedule_missing" && (
                <>
                  <div>
                    <dt>Matched doctor</dt>
                    <dd>{selectedEvent.scheduleDoctorName}</dd>
                  </div>
                  <div>
                    <dt>Specialty</dt>
                    <dd>{selectedEvent.scheduleSpecialty}</dd>
                  </div>
                  <div>
                    <dt>Doctor schedule</dt>
                    <dd className="schedule-unmatched">
                      Attendance is not configured yet. This request is
                      temporarily shown on each requested clinic workday.
                    </dd>
                  </div>
                </>
              )}
              <div>
                <dt>Submitted</dt>
                <dd>
                  {new Intl.DateTimeFormat("en", {
                    dateStyle: "medium",
                    timeStyle: "short",
                  }).format(new Date(selectedEvent.submittedAt))}
                </dd>
              </div>
            </dl>
            {["linked", "schedule_missing"].includes(
              selectedEvent.scheduleStatus,
            ) &&
              selectedEvent.scheduleSourceNote && (
                <div className="schedule-trace-note">
                  <Icon name="calendar" />
                  <p>{selectedEvent.scheduleSourceNote}</p>
                </div>
              )}
            <div className="privacy-note">
              <Icon name="alert" />
              <p>
                Reasons, email addresses, notes, and documents stay out of the
                calendar and are fetched only from the authorized Requests
                workspace.
              </p>
            </div>
            {currentUser.role !== "viewer" && (
              <Link
                className="primary-button request-detail-link"
                href={`/requests?id=${encodeURIComponent(selectedEvent.id)}`}
              >
                Open private request details
              </Link>
            )}
          </section>
        </div>
      )}

      {settingsOpen && (
        <div
          className={
            settingsPage
              ? "settings-page-workspace"
              : "modal-backdrop settings-backdrop"
          }
          role="presentation"
          onMouseDown={() => {
            if (!settingsPage) setSettingsOpen(false);
          }}
        >
          <section
            className={
              settingsPage ? "settings-page-surface" : "settings-modal"
            }
            id={settingsPage ? "workspace-content" : undefined}
            tabIndex={settingsPage ? -1 : undefined}
            role={settingsPage ? "main" : "dialog"}
            aria-modal={settingsPage ? undefined : true}
            aria-labelledby="settings-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="settings-header">
              <div>
                <p className="page-kicker">Workspace administration</p>
                {settingsPage ? (
                  <h1 id="settings-title">Settings</h1>
                ) : (
                  <h2 id="settings-title">Settings</h2>
                )}
                <p>
                  Manage leave policies, coverage rules and access in one place.
                </p>
              </div>
              {!settingsPage && (
                <button
                  className="close-button static"
                  type="button"
                  onClick={() => setSettingsOpen(false)}
                  aria-label="Close settings"
                >
                  <Icon name="close" />
                </button>
              )}
            </header>
            <div className="settings-body">
              <nav className="settings-nav" aria-label="Settings sections">
                {(
                  [
                    "general",
                    "categories",
                    "schedules",
                    "limits",
                    "workflow",
                    "users",
                  ] as SettingsTab[]
                ).map((tab) => (
                  <button
                    type="button"
                    className={settingsTab === tab ? "active" : ""}
                    aria-pressed={settingsTab === tab}
                    onClick={() => setSettingsTab(tab)}
                    key={tab}
                  >
                    {tab === "general"
                      ? "General"
                      : tab === "categories"
                        ? "Leave categories"
                        : tab === "schedules"
                          ? "Doctor schedules"
                          : tab === "employees"
                            ? "Employees"
                            : tab === "limits"
                              ? "Departments & limits"
                              : tab === "workflow"
                                ? "Workflow & routing"
                                : "Access & accounts"}
                  </button>
                ))}
                <Link className="settings-directory-link" href="/people">
                  Employee directory <Icon name="chevron" />
                </Link>
              </nav>
              <div className="settings-content">
                {settingsTab === "general" && (
                  <div className="settings-section">
                    <div className="section-copy">
                      <h3>Calendar preferences</h3>
                      <p>Choose how the director workspace behaves.</p>
                    </div>
                    <label className="field">
                      <span>Clinic display name</span>
                      <input
                        value={draftSettings.general.clinicName}
                        onChange={(event) =>
                          setDraftSettings((current) => ({
                            ...current,
                            general: {
                              ...current.general,
                              clinicName: event.target.value,
                            },
                          }))
                        }
                      />
                    </label>
                    <label className="field">
                      <span>Week starts on</span>
                      <select
                        value={draftSettings.general.weekStartsOn}
                        onChange={(event) =>
                          setDraftSettings((current) => ({
                            ...current,
                            general: {
                              ...current.general,
                              weekStartsOn: Number(event.target.value) as
                                0 | 1 | 6,
                            },
                          }))
                        }
                      >
                        <option value={6}>Saturday</option>
                        <option value={0}>Sunday</option>
                        <option value={1}>Monday</option>
                      </select>
                    </label>
                    <Toggle
                      label="Highlight Fridays"
                      description="Adds a quiet visual treatment to Friday columns."
                      checked={draftSettings.general.highlightFriday}
                      onChange={(checked) =>
                        setDraftSettings((current) => ({
                          ...current,
                          general: {
                            ...current.general,
                            highlightFriday: checked,
                          },
                        }))
                      }
                    />
                    <Toggle
                      label="Count pending requests toward limits"
                      description="Recommended for safe coverage planning."
                      checked={draftSettings.general.countPendingTowardLimits}
                      onChange={(checked) =>
                        setDraftSettings((current) => ({
                          ...current,
                          general: {
                            ...current.general,
                            countPendingTowardLimits: checked,
                          },
                        }))
                      }
                    />
                    <Toggle
                      label="Compact event cards"
                      description="Fits more team members into each day."
                      checked={draftSettings.general.compactEvents}
                      onChange={(checked) =>
                        setDraftSettings((current) => ({
                          ...current,
                          general: {
                            ...current.general,
                            compactEvents: checked,
                          },
                        }))
                      }
                    />
                  </div>
                )}
                {settingsTab === "categories" && (
                  <div className="settings-section wide-section">
                    <div className="section-copy">
                      <h3>Leave categories</h3>
                      <p>
                        Colors and planning thresholds appear throughout the
                        calendar. Inactive categories keep their request history
                        and stop accepting new submissions. Annual Leave and
                        Excuse stay active.
                      </p>
                    </div>
                    <AddLeaveCategory
                      count={draftSettings.categories.length}
                      disabled={saving || creatingDepartment}
                      onCreated={categoryCreated}
                      onBusyChange={setCreatingCategory}
                    />
                    <div className="settings-table category-table">
                      <div className="table-head">
                        <span>Category</span>
                        <span>Color</span>
                        <span>Daily limit</span>
                        <span>Max request</span>
                        <span>Active</span>
                      </div>
                      {draftSettings.categories.map((category, index) => (
                        <div className="table-row" key={category.code}>
                          <input
                            aria-label={`${category.name} name`}
                            value={category.name}
                            onChange={(event) =>
                              setDraftSettings((current) => ({
                                ...current,
                                categories: current.categories.map(
                                  (item, itemIndex) =>
                                    itemIndex === index
                                      ? { ...item, name: event.target.value }
                                      : item,
                                ),
                              }))
                            }
                          />
                          <label className="color-input">
                            <input
                              type="color"
                              value={category.color}
                              onChange={(event) =>
                                setDraftSettings((current) => ({
                                  ...current,
                                  categories: current.categories.map(
                                    (item, itemIndex) =>
                                      itemIndex === index
                                        ? { ...item, color: event.target.value }
                                        : item,
                                  ),
                                }))
                              }
                            />
                            <span>{category.color}</span>
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={99}
                            value={category.maxAwayPerDay}
                            aria-label={`${category.name} daily limit`}
                            onChange={(event) =>
                              setDraftSettings((current) => ({
                                ...current,
                                categories: current.categories.map(
                                  (item, itemIndex) =>
                                    itemIndex === index
                                      ? {
                                          ...item,
                                          maxAwayPerDay: Number(
                                            event.target.value,
                                          ),
                                        }
                                      : item,
                                ),
                              }))
                            }
                          />
                          <label className="number-suffix">
                            <input
                              type="number"
                              min={1}
                              max={366}
                              value={category.maxDaysPerRequest}
                              aria-label={`${category.name} maximum request days`}
                              onChange={(event) =>
                                setDraftSettings((current) => ({
                                  ...current,
                                  categories: current.categories.map(
                                    (item, itemIndex) =>
                                      itemIndex === index
                                        ? {
                                            ...item,
                                            maxDaysPerRequest: Number(
                                              event.target.value,
                                            ),
                                          }
                                        : item,
                                  ),
                                }))
                              }
                            />
                            <span>days</span>
                          </label>
                          <input
                            type="checkbox"
                            checked={category.isActive}
                            disabled={isProtectedLeaveCategory(category.code)}
                            title={
                              isProtectedLeaveCategory(category.code)
                                ? "This category must stay active for its dedicated processing rules."
                                : undefined
                            }
                            aria-label={`${category.name} active`}
                            onChange={(event) =>
                              setDraftSettings((current) => ({
                                ...current,
                                categories: current.categories.map(
                                  (item, itemIndex) =>
                                    itemIndex === index
                                      ? {
                                          ...item,
                                          isActive: event.target.checked,
                                        }
                                      : item,
                                ),
                              }))
                            }
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {settingsTab === "schedules" && selectedDoctor && (
                  <div className="settings-section schedule-settings-section">
                    <div className="section-copy">
                      <h3>Doctor attendance schedules</h3>
                      <p>
                        Doctor leave appears only on rostered attendance days.
                        Form names are matched to this English roster.
                      </p>
                    </div>
                    <label className="field schedule-doctor-picker">
                      <span>Doctor</span>
                      <select
                        value={selectedDoctor.code}
                        onChange={(event) =>
                          setSelectedDoctorCode(event.target.value)
                        }
                      >
                        {draftSettings.doctorSchedules.map((doctor) => (
                          <option key={doctor.code} value={doctor.code}>
                            {doctor.displayName}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="schedule-identity-grid">
                      <label className="field">
                        <span>Form / calendar name</span>
                        <input
                          value={selectedDoctor.displayName}
                          onChange={(event) =>
                            updateDoctor(selectedDoctor.code, (doctor) => ({
                              ...doctor,
                              displayName: event.target.value,
                            }))
                          }
                        />
                      </label>
                      <label className="field">
                        <span>Specialty</span>
                        <input
                          value={selectedDoctor.specialty}
                          onChange={(event) =>
                            updateDoctor(selectedDoctor.code, (doctor) => ({
                              ...doctor,
                              specialty: event.target.value,
                            }))
                          }
                        />
                      </label>
                    </div>
                    {selectedDoctor.entries.some(
                      (entry) => entry.recurrence === "alternating",
                    ) && (
                      <label className="field alternating-anchor-field">
                        <span>Alternating attendance-week anchor</span>
                        <input
                          type="date"
                          value={selectedDoctor.alternatingWeekAnchor ?? ""}
                          onChange={(event) =>
                            updateDoctor(selectedDoctor.code, (doctor) => ({
                              ...doctor,
                              alternatingWeekAnchor: event.target.value || null,
                            }))
                          }
                        />
                        <small>
                          Pick any date inside a week when the doctor attends.
                          The next week is treated as off.
                        </small>
                      </label>
                    )}
                    <div className="schedule-week-editor">
                      <div className="schedule-week-heading">
                        <span>Day</span>
                        <span>Clinic(s)</span>
                        <span>Frequency</span>
                        <span>Printed time</span>
                      </div>
                      {fullWeekdayNames.map((weekdayName, weekday) => {
                        const entry = selectedDoctor.entries.find(
                          (item) => item.weekday === weekday,
                        );
                        return (
                          <div
                            className={`schedule-day-row${entry ? " enabled" : ""}`}
                            key={weekdayName}
                          >
                            <label className="schedule-day-toggle">
                              <input
                                type="checkbox"
                                checked={Boolean(entry)}
                                onChange={(event) =>
                                  toggleDoctorDay(
                                    selectedDoctor.code,
                                    weekday,
                                    event.target.checked,
                                  )
                                }
                              />
                              <strong>{weekdayName}</strong>
                            </label>
                            <input
                              aria-label={`${weekdayName} clinics`}
                              disabled={!entry}
                              placeholder="e.g. 7, 8"
                              value={entry?.clinics ?? ""}
                              onChange={(event) =>
                                updateDoctorEntry(
                                  selectedDoctor.code,
                                  weekday,
                                  (current) => ({
                                    ...current,
                                    clinics: event.target.value,
                                  }),
                                )
                              }
                            />
                            <select
                              aria-label={`${weekdayName} frequency`}
                              disabled={!entry}
                              value={entry?.recurrence ?? "weekly"}
                              onChange={(event) => {
                                const recurrence = event.target.value as
                                  "alternating" | "weekly";
                                updateDoctor(selectedDoctor.code, (doctor) => ({
                                  ...doctor,
                                  alternatingWeekAnchor:
                                    recurrence === "alternating" &&
                                    doctor.alternatingWeekAnchor === null
                                      ? today
                                      : doctor.alternatingWeekAnchor,
                                  entries: doctor.entries.map((current) =>
                                    current.weekday === weekday
                                      ? { ...current, recurrence }
                                      : current,
                                  ),
                                }));
                              }}
                            >
                              <option value="weekly">Every week</option>
                              <option value="alternating">
                                Every other week
                              </option>
                            </select>
                            <input
                              aria-label={`${weekdayName} printed time`}
                              disabled={!entry}
                              placeholder="Optional"
                              value={entry?.timeLabel ?? ""}
                              onChange={(event) =>
                                updateDoctorEntry(
                                  selectedDoctor.code,
                                  weekday,
                                  (current) => ({
                                    ...current,
                                    timeLabel: event.target.value || null,
                                  }),
                                )
                              }
                            />
                          </div>
                        );
                      })}
                    </div>
                    <div className="settings-callout schedule-source-note">
                      <Icon name="calendar" />
                      <p>{selectedDoctor.sourceNote}</p>
                    </div>
                  </div>
                )}
                {settingsTab === "limits" && (
                  <div className="settings-section wide-section">
                    <div className="section-copy">
                      <h3>Department coverage limits</h3>
                      <p>
                        Show warnings before too many people in one team are
                        away. Team size is calculated from the active employee
                        roster.
                      </p>
                    </div>
                    <AddDepartment
                      count={settings.departments.length}
                      disabled={saving || creatingCategory}
                      onCreated={departmentCreated}
                      onBusyChange={setCreatingDepartment}
                    />
                    <div className="settings-table limits-table">
                      <div className="table-head">
                        <span>Department</span>
                        <span>Color</span>
                        <span>Team size</span>
                        <span>Warn at</span>
                        <span>Maximum away</span>
                      </div>
                      {draftSettings.departmentLimits.map((limit, index) => {
                        const department = settings.departments.find(
                          (item) => item.code === limit.departmentCode,
                        );
                        return (
                          <div className="table-row" key={limit.departmentCode}>
                            <strong>
                              {department?.name ?? limit.departmentCode}
                            </strong>
                            <label className="color-input">
                              <input
                                type="color"
                                value={limit.color}
                                aria-label={`${department?.name} color`}
                                onChange={(event) =>
                                  setDraftSettings((current) => ({
                                    ...current,
                                    departmentLimits:
                                      current.departmentLimits.map(
                                        (item, itemIndex) =>
                                          itemIndex === index
                                            ? {
                                                ...item,
                                                color: event.target.value,
                                              }
                                            : item,
                                      ),
                                  }))
                                }
                              />
                              <span>{limit.color}</span>
                            </label>
                            <label className="number-suffix roster-managed-count">
                              <output
                                aria-label={`${department?.name} active staff count`}
                              >
                                {limit.staffCount}
                              </output>
                              <span>staff</span>
                            </label>
                            <label className="number-suffix">
                              <input
                                type="number"
                                min={1}
                                max={limit.maxAwayPerDay}
                                value={limit.warningAt}
                                aria-label={`${department?.name} warning threshold`}
                                onChange={(event) =>
                                  setDraftSettings((current) => ({
                                    ...current,
                                    departmentLimits:
                                      current.departmentLimits.map(
                                        (item, itemIndex) =>
                                          itemIndex === index
                                            ? {
                                                ...item,
                                                warningAt: Number(
                                                  event.target.value,
                                                ),
                                              }
                                            : item,
                                      ),
                                  }))
                                }
                              />
                              <span>away</span>
                            </label>
                            <label className="number-suffix">
                              <input
                                type="number"
                                min={1}
                                max={99}
                                value={limit.maxAwayPerDay}
                                aria-label={`${department?.name} maximum away`}
                                onChange={(event) =>
                                  setDraftSettings((current) => ({
                                    ...current,
                                    departmentLimits:
                                      current.departmentLimits.map(
                                        (item, itemIndex) =>
                                          itemIndex === index
                                            ? {
                                                ...item,
                                                maxAwayPerDay: Number(
                                                  event.target.value,
                                                ),
                                                warningAt: Math.min(
                                                  item.warningAt,
                                                  Number(event.target.value),
                                                ),
                                              }
                                            : item,
                                      ),
                                  }))
                                }
                              />
                              <span>away</span>
                            </label>
                          </div>
                        );
                      })}
                    </div>
                    <div className="settings-callout">
                      <Icon name="alert" />
                      <p>
                        Limits create planning alerts; they do not automatically
                        reject sick or emergency requests.
                      </p>
                    </div>
                  </div>
                )}
                {(settingsTab === "employees" ||
                  settingsTab === "workflow" ||
                  settingsTab === "users") && (
                  <DirectorSettingsPanels
                    activeTab={settingsTab}
                    currentUser={currentUser}
                    departments={settings.departments}
                    onDirectoryChanged={refreshDirectory}
                    onSelectTab={(tab) => {
                      if (tab === "employees") router.push("/people");
                      else setSettingsTab(tab);
                    }}
                  />
                )}
              </div>
            </div>
            <footer className="settings-footer">
              <span role="status">
                {notice ||
                  (settingsTab === "employees" ||
                  settingsTab === "workflow" ||
                  settingsTab === "users"
                    ? "Changes are saved with each action."
                    : "Review your changes, then save to apply them.")}
              </span>
              <div>
                <button
                  className="secondary-button"
                  type="button"
                  onClick={() => {
                    if (settingsPage) {
                      if (
                        settingsTab === "employees" ||
                        settingsTab === "workflow" ||
                        settingsTab === "users"
                      ) {
                        setNotice("");
                        return;
                      }
                      setDraftSettings(cloneSettings(settings));
                      setNotice("Unsaved changes discarded.");
                    } else setSettingsOpen(false);
                  }}
                >
                  {settingsTab === "employees" ||
                  settingsTab === "workflow" ||
                  settingsTab === "users"
                    ? "Dismiss notice"
                    : "Discard changes"}
                </button>
                {settingsTab !== "employees" &&
                  settingsTab !== "workflow" &&
                  settingsTab !== "users" && (
                    <button
                      className="primary-button"
                      type="button"
                      disabled={
                        saving || creatingCategory || creatingDepartment
                      }
                      onClick={() => void saveSettings()}
                    >
                      {saving ? "Saving…" : "Save changes"}
                    </button>
                  )}
              </div>
            </footer>
          </section>
        </div>
      )}
    </div>
  );
}

function Toggle({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="toggle-row">
      <span>
        <strong>{label}</strong>
        <small>{description}</small>
      </span>
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <i aria-hidden="true" />
    </label>
  );
}
