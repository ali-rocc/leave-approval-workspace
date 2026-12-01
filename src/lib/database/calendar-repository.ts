import type { DatabaseSync } from "node:sqlite";

import type { PostgresClient } from "@/lib/database/postgres";
import {
  getCalendarEventsPostgres,
  getCalendarSettingsPostgres,
  updateCalendarSettingsPostgres,
} from "@/lib/database/postgres-calendar-repository";
import { isPostgresDatabase } from "@/lib/database/runtime-database";
import { assertCategoryActivation } from "@/lib/domain/leave-category";

import type {
  CalendarEvent,
  CalendarSettings,
  CalendarSettingsUpdate,
  DoctorScheduleSetting,
} from "@/lib/domain/calendar";
import {
  matchDoctorName,
  projectDoctorShifts,
  type DoctorNameCandidate,
} from "@/lib/domain/doctor-schedule";

interface EventRow {
  category_code: string | null;
  category_color: string | null;
  category_name: string | null;
  department_code: string;
  department_color: string;
  department_name: string;
  decision_state: CalendarEvent["decisionState"];
  duration_minutes: number | null;
  employee_id: string | null;
  employee_name: string;
  end_date: string;
  end_time: string | null;
  id: string;
  leave_category: string | null;
  leave_type_code: string;
  request_kind: "leave" | "excuse";
  roster_employee_name: string | null;
  start_date: string;
  start_time: string | null;
  status: string;
  submitted_at: string;
}

interface AnnualLeaveDateRow {
  leave_date: string;
  leave_request_id: string;
}

interface PreferencesRow {
  clinic_name: string;
  compact_events: number;
  count_pending_toward_limits: number;
  highlight_friday: number;
  updated_at: string;
  week_starts_on: 0 | 1 | 6;
}

interface CategoryRow {
  code: string;
  color: string;
  is_active: number;
  max_away_per_day: number;
  max_days_per_request: number;
  name: string;
}

interface DepartmentLimitRow {
  department_code: string;
  color: string;
  department_name: string;
  max_away_per_day: number;
  staff_count: number;
  warning_at: number;
}

interface DoctorRow {
  alternating_week_anchor: string | null;
  code: string;
  display_name: string;
  employee_id: string | null;
  is_active: number;
  source_note: string;
  specialty: string;
}

interface DoctorAliasRow {
  doctor_code: string;
  normalized_alias: string;
}

interface DoctorScheduleEntryRow {
  clinics: string;
  doctor_code: string;
  recurrence: "alternating" | "weekly";
  time_label: string | null;
  weekday: number;
}

interface DoctorDirectory {
  candidates: DoctorNameCandidate[];
  doctorCodeByEmployeeId: Map<string, string>;
  doctorsByCode: Map<string, DoctorScheduleSetting>;
  doctors: DoctorScheduleSetting[];
}

function getDoctorDirectory(database: DatabaseSync): DoctorDirectory {
  const doctorRows = database
    .prepare(
      `
        select d.code, d.display_name, d.specialty,
          d.alternating_week_anchor, d.source_note, d.employee_id,
          case when d.is_active = 1 and coalesce(e.is_active, 1) = 1
            then 1 else 0 end as is_active
        from doctors d
        left join employees e on e.id = d.employee_id
        order by d.display_name
      `,
    )
    .all() as unknown as DoctorRow[];
  const aliasRows = database
    .prepare("select normalized_alias, doctor_code from doctor_aliases")
    .all() as unknown as DoctorAliasRow[];
  const entryRows = database
    .prepare(
      `
        select doctor_code, weekday, clinics, time_label, recurrence
        from doctor_schedule_entries
        order by doctor_code, weekday
      `,
    )
    .all() as unknown as DoctorScheduleEntryRow[];

  const allDoctors = doctorRows.map((doctor) => ({
    alternatingWeekAnchor: doctor.alternating_week_anchor,
    code: doctor.code,
    displayName: doctor.display_name,
    entries: entryRows
      .filter((entry) => entry.doctor_code === doctor.code)
      .map((entry) => ({
        clinics: entry.clinics,
        recurrence: entry.recurrence,
        timeLabel: entry.time_label,
        weekday: entry.weekday,
      })),
    sourceNote: doctor.source_note,
    specialty: doctor.specialty,
  }));
  const doctorsByCode = new Map(
    allDoctors.map((doctor) => [doctor.code, doctor]),
  );
  const aliasesByDoctor = new Map<string, string[]>();
  for (const alias of aliasRows) {
    if (!doctorsByCode.has(alias.doctor_code)) continue;
    const aliases = aliasesByDoctor.get(alias.doctor_code) ?? [];
    aliases.push(alias.normalized_alias);
    aliasesByDoctor.set(alias.doctor_code, aliases);
  }

  const activeDoctorCodes = new Set(
    doctorRows
      .filter((doctor) => doctor.is_active === 1)
      .map((doctor) => doctor.code),
  );
  const doctors = allDoctors.filter((doctor) =>
    activeDoctorCodes.has(doctor.code),
  );

  return {
    candidates: doctors.map((doctor) => ({
      aliases: aliasesByDoctor.get(doctor.code) ?? [],
      code: doctor.code,
      displayName: doctor.displayName,
    })),
    doctorCodeByEmployeeId: new Map(
      doctorRows.flatMap((doctor) =>
        doctor.employee_id
          ? ([[doctor.employee_id, doctor.code]] as Array<[string, string]>)
          : [],
      ),
    ),
    doctors,
    doctorsByCode,
  };
}

export function getCalendarEvents(
  database: DatabaseSync,
  start: string,
  end: string,
): CalendarEvent[];
export function getCalendarEvents(
  database: PostgresClient,
  start: string,
  end: string,
): Promise<CalendarEvent[]>;
export function getCalendarEvents(
  database: DatabaseSync | PostgresClient,
  start: string,
  end: string,
): CalendarEvent[] | Promise<CalendarEvent[]> {
  if (isPostgresDatabase(database)) {
    return getCalendarEventsPostgres(database, start, end);
  }
  const rows = database
    .prepare(
      `
        select
          lr.id,
          lr.employee_id,
          lr.employee_name,
          lr.department_code,
          d.name as department_name,
          dl.color as department_color,
          lr.leave_type_code,
          leave_type.duration_minutes,
          lr.request_kind,
          lr.leave_category,
          lr.start_date,
          lr.end_date,
          lr.start_time,
          lr.end_time,
          lr.status,
          case
            when lr.status = 'approved' and lr.approval_mode = 'supervisor_then_director'
              then 'director_approved'
            when lr.status = 'approved' then 'approved'
            when lr.status = 'rejected' then 'rejected'
            when lr.status = 'cancelled' then 'cancelled'
            when lr.approval_mode = 'manager_one_step' then 'awaiting_decision'
            when exists (
              select 1 from approval_actions approval
              where approval.leave_request_id = lr.id
                and approval.approval_cycle = lr.approval_cycle
                and approval.stage = 'hr_review'
                and approval.action in ('approve', 'override_approve')
            ) then 'hr_approved'
            when exists (
              select 1 from approval_actions approval
              where approval.leave_request_id = lr.id
                and approval.approval_cycle = lr.approval_cycle
                and approval.stage = 'supervisor_review'
                and approval.action in ('approve', 'override_approve')
            ) then 'supervisor_approved'
            else 'awaiting_supervisor'
          end as decision_state,
          lr.submitted_at,
          e.display_name as roster_employee_name,
          c.code as category_code,
          c.name as category_name,
          c.color as category_color
        from leave_requests lr
        join departments d on d.code = lr.department_code
        join department_limits dl on dl.department_code = lr.department_code
        join leave_types leave_type on leave_type.code = lr.leave_type_code
        left join employees e on e.id = lr.employee_id
        left join leave_categories c
          on c.code = lr.leave_category_code
        where lr.start_date <= ? and lr.end_date >= ?
          and lr.status in ('pending', 'approved')
        order by lr.start_date, lr.employee_name
      `,
    )
    .all(end, start) as unknown as EventRow[];

  const annualLeaveDateRows = database
    .prepare(
      `
        select snapshot.leave_request_id, snapshot.leave_date
        from annual_leave_request_dates snapshot
        join leave_requests request
          on request.id = snapshot.leave_request_id
          and request.approval_cycle = snapshot.approval_cycle
        where request.leave_category_code = 'annual_leave'
          and request.start_date <= ? and request.end_date >= ?
          and request.status in ('pending', 'approved')
        order by snapshot.leave_request_id, snapshot.leave_date
      `,
    )
    .all(end, start) as unknown as AnnualLeaveDateRow[];
  const annualLeaveDatesByRequest = new Map<string, string[]>();
  for (const snapshot of annualLeaveDateRows) {
    const dates =
      annualLeaveDatesByRequest.get(snapshot.leave_request_id) ?? [];
    dates.push(snapshot.leave_date);
    annualLeaveDatesByRequest.set(snapshot.leave_request_id, dates);
  }

  const doctorDirectory = getDoctorDirectory(database);

  return rows.map((row) => {
    const isPermission = row.start_time !== null;
    const linkedDoctorCode = row.employee_id
      ? (doctorDirectory.doctorCodeByEmployeeId.get(row.employee_id) ?? null)
      : null;
    const matchedDoctorCode =
      row.department_code === "doctors"
        ? (linkedDoctorCode ??
          matchDoctorName(row.employee_name, doctorDirectory.candidates))
        : null;
    const doctor = matchedDoctorCode
      ? doctorDirectory.doctorsByCode.get(matchedDoctorCode)
      : undefined;
    const projectedStart = row.start_date > start ? row.start_date : start;
    const projectedEnd = row.end_date < end ? row.end_date : end;
    const scheduledShifts = doctor
      ? projectDoctorShifts(projectedStart, projectedEnd, doctor)
      : [];
    return {
      annualLeaveDates: annualLeaveDatesByRequest.get(row.id) ?? [],
      categoryCode:
        row.category_code ?? (isPermission ? "permission" : "other"),
      categoryColor:
        row.category_color ?? (isPermission ? "#0891b2" : "#64748b"),
      categoryName:
        row.category_name ??
        row.leave_category ??
        (isPermission ? "Permission" : "Other"),
      departmentCode: row.department_code,
      departmentColor: row.department_color,
      departmentName: row.department_name,
      decisionState: row.decision_state,
      durationMinutes: row.duration_minutes,
      // Preserve the submitted value in the private request record, while the
      // calendar uses the roster's canonical English name once an alias links.
      employeeName:
        doctor?.displayName ?? row.roster_employee_name ?? row.employee_name,
      endDate: row.end_date,
      endTime: row.end_time,
      id: row.id,
      leaveType: row.leave_type_code,
      requestKind: row.request_kind,
      scheduleDoctorCode: doctor?.code ?? null,
      scheduleDoctorName: doctor?.displayName ?? null,
      scheduleSourceNote: doctor?.sourceNote ?? null,
      scheduleSpecialty: doctor?.specialty ?? null,
      scheduleStatus:
        row.department_code !== "doctors"
          ? "not_applicable"
          : doctor
            ? doctor.entries.length > 0
              ? "linked"
              : "schedule_missing"
            : "unmatched",
      scheduledShifts,
      startDate: row.start_date,
      startTime: row.start_time,
      status: row.status,
      submittedAt: row.submitted_at,
    };
  });
}

export function getCalendarSettings(database: DatabaseSync): CalendarSettings;
export function getCalendarSettings(
  database: PostgresClient,
): Promise<CalendarSettings>;
export function getCalendarSettings(
  database: DatabaseSync | PostgresClient,
): CalendarSettings | Promise<CalendarSettings> {
  if (isPostgresDatabase(database)) {
    return getCalendarSettingsPostgres(database);
  }
  const preferences = database
    .prepare(
      `
        select clinic_name, week_starts_on, highlight_friday,
          count_pending_toward_limits, compact_events, updated_at
        from calendar_preferences
        where id = 1
      `,
    )
    .get() as unknown as PreferencesRow;
  const categories = database
    .prepare(
      `
        select code, name, color, max_away_per_day, max_days_per_request, is_active
        from leave_categories
        order by display_order, name
      `,
    )
    .all() as unknown as CategoryRow[];
  const departmentLimits = database
    .prepare(
      `
        select d.code as department_code, d.name as department_name,
          dl.color,
          (
            select count(*)
            from employees e
            where e.department_code = d.code and e.is_active = 1
          ) as staff_count,
          dl.max_away_per_day, dl.warning_at
        from departments d
        join department_limits dl on dl.department_code = d.code
        where d.is_active = 1
        order by d.name
      `,
    )
    .all() as unknown as DepartmentLimitRow[];

  return {
    general: {
      clinicName: preferences.clinic_name,
      weekStartsOn: preferences.week_starts_on,
      highlightFriday: preferences.highlight_friday === 1,
      countPendingTowardLimits: preferences.count_pending_toward_limits === 1,
      compactEvents: preferences.compact_events === 1,
    },
    categories: categories.map((category) => ({
      code: category.code,
      name: category.name,
      color: category.color,
      maxAwayPerDay: category.max_away_per_day,
      maxDaysPerRequest: category.max_days_per_request,
      isActive: category.is_active === 1,
    })),
    departmentLimits: departmentLimits.map((limit) => ({
      departmentCode: limit.department_code,
      color: limit.color,
      staffCount: limit.staff_count,
      maxAwayPerDay: limit.max_away_per_day,
      warningAt: limit.warning_at,
    })),
    doctorSchedules: getDoctorDirectory(database).doctors,
    departments: departmentLimits.map((limit) => ({
      code: limit.department_code,
      name: limit.department_name,
    })),
    updatedAt: preferences.updated_at,
  };
}

export function updateCalendarSettings(
  database: DatabaseSync,
  settings: CalendarSettingsUpdate,
): CalendarSettings;
export function updateCalendarSettings(
  database: PostgresClient,
  settings: CalendarSettingsUpdate,
): Promise<CalendarSettings>;
export function updateCalendarSettings(
  database: DatabaseSync | PostgresClient,
  settings: CalendarSettingsUpdate,
): CalendarSettings | Promise<CalendarSettings> {
  assertCategoryActivation(settings.categories);
  if (isPostgresDatabase(database)) {
    return updateCalendarSettingsPostgres(database, settings);
  }
  database.exec("begin immediate");
  try {
    database
      .prepare(
        `
          update calendar_preferences
          set clinic_name = ?, week_starts_on = ?, highlight_friday = ?,
            count_pending_toward_limits = ?, compact_events = ?
          where id = 1
        `,
      )
      .run(
        settings.general.clinicName,
        settings.general.weekStartsOn,
        Number(settings.general.highlightFriday),
        Number(settings.general.countPendingTowardLimits),
        Number(settings.general.compactEvents),
      );

    const updateCategory = database.prepare(
      `
        update leave_categories
        set name = ?, color = ?, max_away_per_day = ?,
          max_days_per_request = ?, is_active = ?
        where code = ?
      `,
    );
    for (const category of settings.categories) {
      const result = updateCategory.run(
        category.name,
        category.color.toLowerCase(),
        category.maxAwayPerDay,
        category.maxDaysPerRequest,
        Number(category.isActive),
        category.code,
      );
      if (result.changes !== 1) {
        throw new Error(`Unknown leave category: ${category.code}`);
      }
    }

    const updateLimit = database.prepare(
      `
        update department_limits
        set color = ?, max_away_per_day = ?, warning_at = ?
        where department_code = ?
      `,
    );
    for (const limit of settings.departmentLimits) {
      const result = updateLimit.run(
        limit.color.toLowerCase(),
        limit.maxAwayPerDay,
        limit.warningAt,
        limit.departmentCode,
      );
      if (result.changes !== 1) {
        throw new Error(`Unknown department: ${limit.departmentCode}`);
      }
    }

    const updateDoctor = database.prepare(
      `
        update doctors
        set display_name = ?, specialty = ?, alternating_week_anchor = ?
        where code = ? and is_active = 1
      `,
    );
    const deleteSchedule = database.prepare(
      "delete from doctor_schedule_entries where doctor_code = ?",
    );
    const updateEmployeeName = database.prepare(
      `
        update employees
        set display_name = ?, version = version + 1
        where id = (select employee_id from doctors where code = ?)
      `,
    );
    const insertSchedule = database.prepare(
      `
        insert into doctor_schedule_entries (
          doctor_code, weekday, clinics, time_label, recurrence
        ) values (?, ?, ?, ?, ?)
      `,
    );
    for (const doctor of settings.doctorSchedules) {
      const result = updateDoctor.run(
        doctor.displayName,
        doctor.specialty,
        doctor.alternatingWeekAnchor,
        doctor.code,
      );
      if (result.changes !== 1) {
        throw new Error(`Unknown doctor: ${doctor.code}`);
      }
      updateEmployeeName.run(doctor.displayName, doctor.code);

      deleteSchedule.run(doctor.code);
      for (const entry of doctor.entries) {
        insertSchedule.run(
          doctor.code,
          entry.weekday,
          entry.clinics,
          entry.timeLabel,
          entry.recurrence,
        );
      }
    }

    database.exec("commit");
  } catch (error) {
    database.exec("rollback");
    throw error;
  }

  return getCalendarSettings(database);
}
