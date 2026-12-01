import type {
  PostgresClient,
  PostgresTransaction,
} from "@/lib/database/postgres";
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
import { assertCategoryActivation } from "@/lib/domain/leave-category";
import { readBatch } from "@/lib/database/read-batch";

type QueryClient = PostgresClient | PostgresTransaction;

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
  end_date: Date | string;
  end_time: string | null;
  id: string;
  leave_category: string | null;
  leave_type_code: string;
  request_kind: "leave" | "excuse";
  roster_employee_name: string | null;
  start_date: Date | string;
  start_time: string | null;
  status: CalendarEvent["status"];
  submitted_at: Date | string;
}

interface AnnualLeaveDateRow {
  leave_date: Date | string;
  leave_request_id: string;
}

interface PreferencesRow {
  clinic_name: string;
  compact_events: boolean;
  count_pending_toward_limits: boolean;
  highlight_friday: boolean;
  updated_at: Date | string;
  week_starts_on: 0 | 1 | 6;
}

interface CategoryRow {
  code: string;
  color: string;
  is_active: boolean;
  max_away_per_day: number;
  max_days_per_request: number;
  name: string;
}

interface DepartmentLimitRow {
  department_code: string;
  color: string;
  department_name: string;
  max_away_per_day: number;
  staff_count: number | string;
  warning_at: number;
}

interface DoctorRow {
  alternating_week_anchor: Date | string | null;
  code: string;
  display_name: string;
  employee_id: string | null;
  is_active: boolean;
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

function asIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function asDate(value: Date | string): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return value.slice(0, 10);
}

function asTime(value: string | null): string | null {
  return value ? value.slice(0, 5) : null;
}

async function getDoctorDirectory(sql: QueryClient): Promise<DoctorDirectory> {
  // Fetch the directory in one round trip and one database snapshot.
  const [directory] = await sql<
    {
      doctors: DoctorRow[];
      aliases: DoctorAliasRow[];
      entries: DoctorScheduleEntryRow[];
    }[]
  >`
    select
      (select coalesce(jsonb_agg(row_to_json(doctor)), '[]'::jsonb) from (
        select d.code, d.display_name, d.specialty,
          d.alternating_week_anchor, d.source_note, d.employee_id,
          (d.is_active and coalesce(e.is_active, true)) as is_active
        from public.doctors d
        left join public.employees e on e.id = d.employee_id
        order by lower(d.display_name)
      ) doctor) as doctors,
      (select coalesce(jsonb_agg(row_to_json(alias)), '[]'::jsonb) from (
        select normalized_alias, doctor_code from public.doctor_aliases
      ) alias) as aliases,
      (select coalesce(jsonb_agg(row_to_json(entry)), '[]'::jsonb) from (
        select doctor_code, weekday, clinics, time_label, recurrence
        from public.doctor_schedule_entries order by doctor_code, weekday
      ) entry) as entries
  `;
  const doctorRows = directory?.doctors ?? [];
  const aliasRows = directory?.aliases ?? [];
  const entryRows = directory?.entries ?? [];

  const allDoctors = doctorRows.map((doctor) => ({
    alternatingWeekAnchor: doctor.alternating_week_anchor
      ? asDate(doctor.alternating_week_anchor)
      : null,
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
    const values = aliasesByDoctor.get(alias.doctor_code) ?? [];
    values.push(alias.normalized_alias);
    aliasesByDoctor.set(alias.doctor_code, values);
  }
  const activeDoctorCodes = new Set(
    doctorRows
      .filter((doctor) => doctor.is_active)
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

export async function getCalendarEventsPostgres(
  sql: PostgresClient,
  start: string,
  end: string,
): Promise<CalendarEvent[]> {
  const rowsRead = sql<EventRow[]>`
    select lr.id, lr.employee_id, lr.employee_name, lr.department_code,
      d.name as department_name, dl.color as department_color,
      lr.leave_type_code, lr.leave_category, lr.start_date, lr.end_date,
      lr.start_time, lr.end_time, lr.status, lr.request_kind,
      leave_type.duration_minutes,
      case
        when lr.status = 'approved' and lr.approval_mode = 'supervisor_then_director'
          then 'director_approved'
        when lr.status = 'approved' then 'approved'
        when lr.status = 'rejected' then 'rejected'
        when lr.status = 'cancelled' then 'cancelled'
        when lr.approval_mode = 'manager_one_step' then 'awaiting_decision'
        when exists (
          select 1 from public.approval_actions approval
          where approval.leave_request_id = lr.id
            and approval.approval_cycle = lr.approval_cycle
            and approval.stage = 'hr_review'
            and approval.action in ('approve', 'override_approve')
        ) then 'hr_approved'
        when exists (
          select 1 from public.approval_actions approval
          where approval.leave_request_id = lr.id
            and approval.approval_cycle = lr.approval_cycle
            and approval.stage = 'supervisor_review'
            and approval.action in ('approve', 'override_approve')
        ) then 'supervisor_approved'
        else 'awaiting_supervisor'
      end as decision_state,
      lr.submitted_at, e.display_name as roster_employee_name,
      c.code as category_code, c.name as category_name,
      c.color as category_color
    from public.leave_requests lr
    join public.departments d on d.code = lr.department_code
    join public.department_limits dl on dl.department_code = lr.department_code
    join public.leave_types leave_type on leave_type.code = lr.leave_type_code
    left join public.employees e on e.id = lr.employee_id
    left join public.leave_categories c
      on c.code = lr.leave_category_code
    where lr.start_date <= ${end}::date and lr.end_date >= ${start}::date
      and lr.status in ('pending', 'approved')
    order by lr.start_date, lower(lr.employee_name)
  `;
  const annualLeaveDatesRead = sql<AnnualLeaveDateRow[]>`
    select snapshot.leave_request_id, snapshot.leave_date
    from public.annual_leave_request_dates snapshot
    join public.leave_requests request
      on request.id = snapshot.leave_request_id
      and request.approval_cycle = snapshot.approval_cycle
    where request.leave_category_code = 'annual_leave'
      and request.start_date <= ${end}::date
      and request.end_date >= ${start}::date
      and request.status in ('pending', 'approved')
    order by snapshot.leave_request_id, snapshot.leave_date
  `;
  const [rows, annualLeaveDateRows, doctorDirectory] = await readBatch([
    () => rowsRead,
    () => annualLeaveDatesRead,
    () => getDoctorDirectory(sql),
  ]);
  const annualLeaveDatesByRequest = new Map<string, string[]>();
  for (const snapshot of annualLeaveDateRows) {
    const dates =
      annualLeaveDatesByRequest.get(snapshot.leave_request_id) ?? [];
    dates.push(asDate(snapshot.leave_date));
    annualLeaveDatesByRequest.set(snapshot.leave_request_id, dates);
  }
  return rows.map((row) => {
    const startDate = asDate(row.start_date);
    const endDate = asDate(row.end_date);
    const startTime = asTime(row.start_time);
    const endTime = asTime(row.end_time);
    const isPermission = startTime !== null;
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
    const projectedStart = startDate > start ? startDate : start;
    const projectedEnd = endDate < end ? endDate : end;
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
      employeeName:
        doctor?.displayName ?? row.roster_employee_name ?? row.employee_name,
      endDate,
      endTime,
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
      startDate,
      startTime,
      status: row.status,
      submittedAt: asIso(row.submitted_at),
    };
  });
}

export async function getCalendarSettingsPostgres(
  sql: PostgresClient,
): Promise<CalendarSettings> {
  const settingsRead = sql<
    {
      preferences: PreferencesRow | null;
      categories: CategoryRow[];
      departments: DepartmentLimitRow[];
    }[]
  >`
    select
      (select row_to_json(preference) from (
        select clinic_name, week_starts_on, highlight_friday,
          count_pending_toward_limits, compact_events, updated_at
        from public.calendar_preferences where id = 1
      ) preference) as preferences,
      (select coalesce(jsonb_agg(row_to_json(category)), '[]'::jsonb) from (
        select code, name, color, max_away_per_day, max_days_per_request, is_active
        from public.leave_categories order by display_order, lower(name)
      ) category) as categories,
      (select coalesce(jsonb_agg(row_to_json(department)), '[]'::jsonb) from (
        select d.code as department_code, d.name as department_name, dl.color,
          (select count(*) from public.employee_department_memberships membership
            join public.employees employee on employee.id = membership.employee_id
            where membership.department_code = d.code and employee.is_active = true
          ) as staff_count,
          dl.max_away_per_day, dl.warning_at
        from public.departments d
        join public.department_limits dl on dl.department_code = d.code
        where d.is_active = true order by lower(d.name)
      ) department) as departments
  `;
  const [[stored], doctorDirectory] = await readBatch([
    () => settingsRead,
    () => getDoctorDirectory(sql),
  ]);
  const preferences = stored?.preferences;
  if (!preferences) throw new Error("Calendar preferences are not configured");
  const categories = stored.categories;
  const departmentLimits = stored.departments;
  return {
    general: {
      clinicName: preferences.clinic_name,
      weekStartsOn: preferences.week_starts_on,
      highlightFriday: preferences.highlight_friday,
      countPendingTowardLimits: preferences.count_pending_toward_limits,
      compactEvents: preferences.compact_events,
    },
    categories: categories.map((category) => ({
      code: category.code,
      name: category.name,
      color: category.color,
      maxAwayPerDay: category.max_away_per_day,
      maxDaysPerRequest: category.max_days_per_request,
      isActive: category.is_active,
    })),
    departmentLimits: departmentLimits.map((limit) => ({
      departmentCode: limit.department_code,
      color: limit.color,
      staffCount: Number(limit.staff_count),
      maxAwayPerDay: limit.max_away_per_day,
      warningAt: limit.warning_at,
    })),
    doctorSchedules: doctorDirectory.doctors,
    departments: departmentLimits.map((limit) => ({
      code: limit.department_code,
      name: limit.department_name,
    })),
    updatedAt: asIso(preferences.updated_at),
  };
}

export async function updateCalendarSettingsPostgres(
  sql: PostgresClient,
  settings: CalendarSettingsUpdate,
): Promise<CalendarSettings> {
  assertCategoryActivation(settings.categories);
  await sql.begin(async (transaction) => {
    await transaction`
      update public.calendar_preferences
      set clinic_name = ${settings.general.clinicName},
        week_starts_on = ${settings.general.weekStartsOn},
        highlight_friday = ${settings.general.highlightFriday},
        count_pending_toward_limits = ${settings.general.countPendingTowardLimits},
        compact_events = ${settings.general.compactEvents},
        updated_at = now()
      where id = 1
    `;
    for (const category of settings.categories) {
      const rows = await transaction<Array<{ code: string }>>`
        update public.leave_categories
        set name = ${category.name}, color = ${category.color.toLowerCase()},
          max_away_per_day = ${category.maxAwayPerDay},
          max_days_per_request = ${category.maxDaysPerRequest},
          is_active = ${category.isActive}, updated_at = now()
        where code = ${category.code}
        returning code
      `;
      if (rows.length !== 1) {
        throw new Error(`Unknown leave category: ${category.code}`);
      }
    }
    for (const limit of settings.departmentLimits) {
      const rows = await transaction<Array<{ department_code: string }>>`
        update public.department_limits
        set color = ${limit.color.toLowerCase()},
          max_away_per_day = ${limit.maxAwayPerDay},
          warning_at = ${limit.warningAt}, updated_at = now()
        where department_code = ${limit.departmentCode}
        returning department_code
      `;
      if (rows.length !== 1) {
        throw new Error(`Unknown department: ${limit.departmentCode}`);
      }
    }
    for (const doctor of settings.doctorSchedules) {
      const rows = await transaction<Array<{ employee_id: string | null }>>`
        update public.doctors
        set display_name = ${doctor.displayName},
          specialty = ${doctor.specialty},
          alternating_week_anchor = ${doctor.alternatingWeekAnchor}::date,
          updated_at = now()
        where code = ${doctor.code} and is_active = true
        returning employee_id
      `;
      if (rows.length !== 1) throw new Error(`Unknown doctor: ${doctor.code}`);
      if (rows[0]?.employee_id) {
        await transaction`
          update public.employees
          set display_name = ${doctor.displayName}, version = version + 1,
            updated_at = now()
          where id = ${rows[0].employee_id}
        `;
      }
      await transaction`
        delete from public.doctor_schedule_entries
        where doctor_code = ${doctor.code}
      `;
      for (const entry of doctor.entries) {
        await transaction`
          insert into public.doctor_schedule_entries (
            doctor_code, weekday, clinics, time_label, recurrence
          ) values (
            ${doctor.code}, ${entry.weekday}, ${entry.clinics},
            ${entry.timeLabel}, ${entry.recurrence}
          )
        `;
      }
    }
  });
  return getCalendarSettingsPostgres(sql);
}
