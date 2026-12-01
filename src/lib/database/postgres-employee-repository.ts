import { randomUUID } from "node:crypto";

import type {
  PostgresClient,
  PostgresTransaction,
} from "@/lib/database/postgres";
import { EmployeeManagementError } from "@/lib/database/management-errors";
import {
  type CreateEmployeeInput,
  type EmployeeDepartment,
  normalizeEmployeeAlias,
  type RosterEmployee,
  type UpdateEmployeeInput,
} from "@/lib/domain/employee";
import {
  matchDoctorName,
  normalizeDoctorName,
  type DoctorNameCandidate,
} from "@/lib/domain/doctor-schedule";

type PostgresSql = PostgresClient | PostgresTransaction;

interface EmployeeRow {
  archived_at: Date | string | null;
  birth_date: Date | string | null;
  created_at: Date | string;
  department_code: string;
  department_codes: string[];
  department_name: string;
  department_names: string[];
  display_name: string;
  doctor_code: string | null;
  email: string | null;
  id: string;
  is_active: boolean;
  specialty: string | null;
  updated_at: Date | string;
  version: number;
}

interface ResolvedEmployee {
  departmentCode: string;
  displayName: string;
  id: string;
}

interface AliasRow {
  alias: string;
  employee_id: string;
}

interface DoctorCandidateRow {
  code: string;
  display_name: string;
  employee_id: string;
}

function asIso(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function asDate(value: Date | string | null): string | null {
  if (!value) return null;
  return value instanceof Date
    ? value.toISOString().slice(0, 10)
    : value.slice(0, 10);
}

function normalizeEmail(value: string | null | undefined): string | null {
  const normalized = value?.trim().toLowerCase() ?? "";
  return normalized || null;
}

function mapEmployee(row: EmployeeRow, aliases: string[]): RosterEmployee {
  return {
    aliases,
    archivedAt: row.archived_at ? asIso(row.archived_at) : null,
    birthDate: asDate(row.birth_date),
    createdAt: asIso(row.created_at),
    departmentCode: row.department_code,
    departmentCodes:
      row.department_codes.length > 0
        ? row.department_codes
        : [row.department_code],
    departmentName: row.department_name,
    departmentNames:
      row.department_names.length > 0
        ? row.department_names
        : [row.department_name],
    displayName: row.display_name,
    doctorCode: row.doctor_code,
    email: row.email,
    id: row.id,
    isActive: row.is_active,
    specialty: row.specialty,
    updatedAt: asIso(row.updated_at),
    version: row.version,
  };
}

async function employeeRows(
  sql: PostgresSql,
  employeeId?: string,
): Promise<EmployeeRow[]> {
  if (employeeId) {
    return sql<EmployeeRow[]>`
      select e.id, e.display_name, e.email, e.birth_date, e.department_code,
        dpt.name as department_name, e.is_active, e.archived_at, e.version,
        e.created_at, e.updated_at, d.code as doctor_code, d.specialty,
        array(
          select membership.department_code
          from public.employee_department_memberships membership
          join public.departments department
            on department.code = membership.department_code
          where membership.employee_id = e.id
          order by (membership.department_code = e.department_code) desc,
            lower(department.name)
        ) as department_codes,
        array(
          select department.name
          from public.employee_department_memberships membership
          join public.departments department
            on department.code = membership.department_code
          where membership.employee_id = e.id
          order by (membership.department_code = e.department_code) desc,
            lower(department.name)
        ) as department_names
      from public.employees e
      join public.departments dpt on dpt.code = e.department_code
      left join public.doctors d on d.employee_id = e.id
      where e.id = ${employeeId}
      limit 1
    `;
  }

  return sql<EmployeeRow[]>`
    select e.id, e.display_name, e.email, e.birth_date, e.department_code,
      dpt.name as department_name, e.is_active, e.archived_at, e.version,
      e.created_at, e.updated_at, d.code as doctor_code, d.specialty,
      array(
        select membership.department_code
        from public.employee_department_memberships membership
        join public.departments department
          on department.code = membership.department_code
        where membership.employee_id = e.id
        order by (membership.department_code = e.department_code) desc,
          lower(department.name)
      ) as department_codes,
      array(
        select department.name
        from public.employee_department_memberships membership
        join public.departments department
          on department.code = membership.department_code
        where membership.employee_id = e.id
        order by (membership.department_code = e.department_code) desc,
          lower(department.name)
      ) as department_names
    from public.employees e
    join public.departments dpt on dpt.code = e.department_code
    left join public.doctors d on d.employee_id = e.id
    order by e.is_active desc, lower(dpt.name), lower(e.display_name)
  `;
}

async function aliasesByEmployee(
  sql: PostgresSql,
  employeeIds: readonly string[],
): Promise<Map<string, string[]>> {
  if (employeeIds.length === 0) return new Map();
  const aliases = await sql<AliasRow[]>`
    select employee_id, alias
    from public.employee_aliases
    where employee_id in ${sql(employeeIds)}
    order by lower(alias)
  `;
  const grouped = new Map<string, string[]>();
  for (const alias of aliases) {
    const values = grouped.get(alias.employee_id) ?? [];
    values.push(alias.alias);
    grouped.set(alias.employee_id, values);
  }
  return grouped;
}

async function getRosterEmployeeFromSql(
  sql: PostgresSql,
  employeeId: string,
): Promise<RosterEmployee | null> {
  const rows = await employeeRows(sql, employeeId);
  const row = rows[0];
  if (!row) return null;
  const aliases = await aliasesByEmployee(sql, [row.id]);
  return mapEmployee(row, aliases.get(row.id) ?? []);
}

export async function getRosterEmployeePostgres(
  sql: PostgresClient,
  employeeId: string,
): Promise<RosterEmployee | null> {
  return getRosterEmployeeFromSql(sql, employeeId);
}

export async function listRosterEmployeesPostgres(
  sql: PostgresClient,
): Promise<RosterEmployee[]> {
  const rows = await employeeRows(sql);
  const aliases = await aliasesByEmployee(
    sql,
    rows.map(({ id }) => id),
  );
  return rows.map((row) => mapEmployee(row, aliases.get(row.id) ?? []));
}

export async function listEmployeeDepartmentsPostgres(
  sql: PostgresClient,
): Promise<EmployeeDepartment[]> {
  return sql<EmployeeDepartment[]>`
    select code, name
    from public.departments
    where is_active = true
    order by lower(name)
  `;
}

function doctorCodeBase(displayName: string): string {
  const normalized = normalizeDoctorName(displayName)
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 54);
  return (
    normalized || `doctor_${randomUUID().replaceAll("-", "").slice(0, 12)}`
  );
}

async function availableDoctorCode(
  sql: PostgresSql,
  displayName: string,
): Promise<string> {
  const base = doctorCodeBase(displayName);
  let code = base;
  let suffix = 2;
  while (true) {
    const rows = await sql<Array<{ exists: boolean }>>`
      select exists(
        select 1 from public.doctors where code = ${code}
      ) as exists
    `;
    if (!rows[0]?.exists) return code;
    code = `${base.slice(0, 58)}_${suffix}`;
    suffix += 1;
  }
}

interface EmployeeIdentityMatch {
  department_code: string;
  display_name: string;
  email: string | null;
  id: string;
  is_active: boolean;
}

async function assertActiveDepartment(
  sql: PostgresSql,
  departmentCode: string,
): Promise<void> {
  const departments = await sql<Array<{ is_active: boolean }>>`
    select is_active
    from public.departments
    where code = ${departmentCode}
    limit 1
  `;
  if (!departments[0]?.is_active) {
    throw new EmployeeManagementError(
      "department_not_found",
      "The selected department is missing or inactive",
    );
  }
}

async function insertEmployeeAliases(
  sql: PostgresSql,
  employeeId: string,
  aliases: readonly string[],
): Promise<void> {
  const normalizedSeen = new Set<string>();
  for (const rawAlias of aliases) {
    const alias = rawAlias.trim();
    const normalized = normalizeEmployeeAlias(alias);
    if (!alias || !normalized || normalizedSeen.has(normalized)) continue;
    normalizedSeen.add(normalized);
    await sql`
      insert into public.employee_aliases (
        employee_id, alias, normalized_alias
      ) values (${employeeId}, ${alias}, ${normalized})
      on conflict (employee_id, normalized_alias) do nothing
    `;
  }
}

async function insertDoctorAliases(
  sql: PostgresSql,
  doctorCode: string,
  aliases: readonly string[],
): Promise<void> {
  const seen = new Set<string>();
  for (const rawAlias of aliases) {
    const normalized = normalizeDoctorName(rawAlias);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);

    const inserted = await sql<Array<{ doctor_code: string }>>`
      insert into public.doctor_aliases (normalized_alias, doctor_code)
      values (${normalized}, ${doctorCode})
      on conflict (normalized_alias) do nothing
      returning doctor_code
    `;
    if (inserted.length === 1) continue;

    const owners = await sql<Array<{ doctor_code: string }>>`
      select doctor_code
      from public.doctor_aliases
      where normalized_alias = ${normalized}
      limit 1
    `;
    if (owners[0]?.doctor_code !== doctorCode) {
      throw new EmployeeManagementError(
        "doctor_alias_exists",
        `The doctor alias “${rawAlias.trim()}” already belongs to another doctor`,
      );
    }
  }
}

async function synchronizeLegacyStaffCount(
  sql: PostgresSql,
  departmentCode: string,
): Promise<void> {
  await sql`
    update public.department_limits
    set staff_count = (
      select count(*)::integer
      from public.employee_department_memberships membership
      join public.employees employee on employee.id = membership.employee_id
      where membership.department_code = ${departmentCode}
        and employee.is_active = true
    )
    where department_code = ${departmentCode}
  `;
}

async function recordAction(
  sql: PostgresSql,
  employeeId: string,
  action: "archive" | "create" | "restore" | "update",
  actorUserId: string,
  before: RosterEmployee | null,
  after: RosterEmployee | null,
): Promise<void> {
  await sql`
    insert into public.employee_roster_actions (
      id, employee_id, action, actor_user_id, before_snapshot, after_snapshot
    ) values (
      ${randomUUID()}, ${employeeId}, ${action}, ${actorUserId},
      ${before ? JSON.stringify(before) : null},
      ${after ? JSON.stringify(after) : null}
    )
  `;
}

function uniqueConstraint(error: unknown): string | null {
  if (
    typeof error !== "object" ||
    error === null ||
    !("code" in error) ||
    (error as { code?: string }).code !== "23505"
  ) {
    return null;
  }
  const postgresError = error as {
    constraint?: string;
    constraint_name?: string;
  };
  return postgresError.constraint_name ?? postgresError.constraint ?? "";
}

function translateEmployeeUniqueViolation(error: unknown): never {
  const constraint = uniqueConstraint(error);
  if (constraint === null) throw error;
  if (constraint.includes("email")) {
    throw new EmployeeManagementError(
      "employee_email_exists",
      "An employee with this email address already exists",
    );
  }
  if (
    constraint.includes("department_name") ||
    constraint.includes("display_name")
  ) {
    throw new EmployeeManagementError(
      "employee_name_exists",
      "An employee with this name already exists in the department",
    );
  }
  if (constraint.includes("doctor_alias")) {
    throw new EmployeeManagementError(
      "doctor_alias_exists",
      "A doctor alias already belongs to another doctor",
    );
  }
  throw error;
}

export async function createRosterEmployeePostgres(
  sql: PostgresClient,
  input: CreateEmployeeInput,
  actorUserId: string,
): Promise<RosterEmployee> {
  const displayName = input.displayName.trim();
  const email = normalizeEmail(input.email);

  try {
    return await sql.begin(async (transaction) => {
      await assertActiveDepartment(transaction, input.departmentCode);
      const identityRows = await transaction<EmployeeIdentityMatch[]>`
        select id, display_name, email, department_code, is_active
        from public.employees
        where (${email}::text is not null and lower(email) = lower(${email}))
           or (
             department_code = ${input.departmentCode}
             and lower(display_name) = lower(${displayName})
           )
        order by id
        for update
      `;
      const normalizedEmail = email?.toLowerCase() ?? null;
      const normalizedName = displayName.toLowerCase();
      const emailMatch = normalizedEmail
        ? identityRows.find(
            (row) => row.email?.toLowerCase() === normalizedEmail,
          )
        : undefined;
      const nameMatch = identityRows.find(
        (row) =>
          row.department_code === input.departmentCode &&
          row.display_name.toLowerCase() === normalizedName,
      );

      if (emailMatch?.is_active) {
        throw new EmployeeManagementError(
          "employee_email_exists",
          "An employee with this email address already exists",
        );
      }
      if (nameMatch && nameMatch.id !== emailMatch?.id) {
        throw new EmployeeManagementError(
          "employee_name_exists",
          nameMatch.is_active
            ? "An employee with this name already exists in the department"
            : "An archived employee with this name already exists in the department. Restore that record from the archived employee list.",
        );
      }
      if (!emailMatch && nameMatch) {
        throw new EmployeeManagementError(
          "employee_name_exists",
          nameMatch.is_active
            ? "An employee with this name already exists in the department"
            : "An archived employee with this name already exists in the department. Restore that record from the archived employee list.",
        );
      }

      const aliases = [displayName, ...input.aliases];
      if (emailMatch) {
        if (emailMatch.department_code !== input.departmentCode) {
          throw new EmployeeManagementError(
            "employee_email_exists",
            "An archived employee with this email address exists in another department. Restore that record from the archived employee list.",
          );
        }

        const before = await getRosterEmployeeFromSql(
          transaction,
          emailMatch.id,
        );
        if (!before) {
          throw new EmployeeManagementError(
            "employee_not_found",
            "Archived employee was not found",
          );
        }
        const updatedRows = await transaction<Array<{ id: string }>>`
          update public.employees
          set display_name = ${displayName},
            email = ${email},
            birth_date = ${input.birthDate ?? null}::date,
            is_active = true,
            archived_at = null,
            version = version + 1,
            updated_by_user_id = ${actorUserId}
          where id = ${before.id}
            and version = ${before.version}
            and is_active = false
          returning id
        `;
        if (updatedRows.length !== 1) {
          throw new EmployeeManagementError(
            "stale_version",
            "This employee changed in another session. Refresh and try again.",
          );
        }

        await insertEmployeeAliases(transaction, before.id, aliases);
        if (before.doctorCode) {
          await transaction`
            update public.doctors
            set display_name = ${displayName},
              specialty = ${input.specialty ?? before.specialty ?? "General Dentistry"},
              is_active = true
            where code = ${before.doctorCode}
          `;
          await insertDoctorAliases(transaction, before.doctorCode, aliases);
        } else if (input.departmentCode === "doctors") {
          const doctorCode = await availableDoctorCode(
            transaction,
            displayName,
          );
          await transaction`
            insert into public.doctors (
              code, display_name, specialty, source_note, is_active, employee_id
            ) values (
              ${doctorCode}, ${displayName},
              ${input.specialty ?? "General Dentistry"},
              ${"Restored through the director employee roster. Configure attendance in Doctor schedules."},
              true, ${before.id}
            )
          `;
          await insertDoctorAliases(transaction, doctorCode, aliases);
        }

        for (const departmentCode of new Set([
          ...before.departmentCodes,
          input.departmentCode,
        ])) {
          await synchronizeLegacyStaffCount(transaction, departmentCode);
        }
        let restored = await getRosterEmployeeFromSql(transaction, before.id);
        if (!restored) {
          throw new Error("Restored employee could not be read back");
        }
        await backfillRosterLinks(transaction, restored);
        restored = await getRosterEmployeeFromSql(transaction, before.id);
        if (!restored) {
          throw new Error("Restored employee could not be read back");
        }
        await recordAction(
          transaction,
          before.id,
          "restore",
          actorUserId,
          before,
          restored,
        );
        return restored;
      }

      const employeeId = randomUUID();
      await transaction`
        insert into public.employees (
          id, display_name, email, birth_date, department_code, created_by_user_id,
          updated_by_user_id
        ) values (
          ${employeeId}, ${displayName}, ${email},
          ${input.birthDate ?? null}::date, ${input.departmentCode},
          ${actorUserId}, ${actorUserId}
        )
      `;

      await insertEmployeeAliases(transaction, employeeId, aliases);

      if (input.departmentCode === "doctors") {
        const doctorCode = await availableDoctorCode(transaction, displayName);
        await transaction`
          insert into public.doctors (
            code, display_name, specialty, source_note, is_active, employee_id
          ) values (
            ${doctorCode}, ${displayName},
            ${input.specialty ?? "General Dentistry"},
            ${"Added through the director employee roster. Configure attendance in Doctor schedules."},
            true, ${employeeId}
          )
        `;
        await insertDoctorAliases(transaction, doctorCode, aliases);
      }

      await synchronizeLegacyStaffCount(transaction, input.departmentCode);
      let created = await getRosterEmployeeFromSql(transaction, employeeId);
      if (!created) throw new Error("Created employee could not be read back");
      await backfillRosterLinks(transaction, created);
      created = await getRosterEmployeeFromSql(transaction, employeeId);
      if (!created) throw new Error("Created employee could not be read back");
      await recordAction(
        transaction,
        employeeId,
        "create",
        actorUserId,
        null,
        created,
      );
      return created;
    });
  } catch (error) {
    if (error instanceof EmployeeManagementError) throw error;
    translateEmployeeUniqueViolation(error);
  }
}

async function doctorCandidates(
  sql: PostgresSql,
): Promise<Array<DoctorNameCandidate & { employeeId: string }>> {
  const [doctors, aliases] = await Promise.all([
    sql<DoctorCandidateRow[]>`
      select d.code, d.display_name, d.employee_id
      from public.doctors d
      join public.employees e on e.id = d.employee_id
      join public.departments dpt on dpt.code = e.department_code
      where d.is_active = true and e.is_active = true and dpt.is_active = true
    `,
    sql<Array<{ doctor_code: string; normalized_alias: string }>>`
      select doctor_code, normalized_alias from public.doctor_aliases
    `,
  ]);
  const aliasesByDoctor = new Map<string, string[]>();
  for (const alias of aliases) {
    const values = aliasesByDoctor.get(alias.doctor_code) ?? [];
    values.push(alias.normalized_alias);
    aliasesByDoctor.set(alias.doctor_code, values);
  }
  return doctors.map((doctor) => ({
    aliases: aliasesByDoctor.get(doctor.code) ?? [],
    code: doctor.code,
    displayName: doctor.display_name,
    employeeId: doctor.employee_id,
  }));
}

async function resolveActiveRosterEmployeeFromSql(
  sql: PostgresSql,
  input: {
    departmentCode: string;
    employeeEmail: string;
    employeeName: string;
  },
): Promise<ResolvedEmployee | null> {
  const email = normalizeEmail(input.employeeEmail);
  if (email) {
    const emailMatches = await sql<
      Array<{ department_code: string; display_name: string; id: string }>
    >`
      select e.id, e.display_name,
        case
          when exists (
            select 1
            from public.employee_department_memberships requested_membership
            join public.departments requested_department
              on requested_department.code = requested_membership.department_code
            where requested_membership.employee_id = e.id
              and requested_membership.department_code = ${input.departmentCode}
              and requested_department.is_active is true
          ) then ${input.departmentCode}
          else e.department_code
        end as department_code
      from public.employees e
      join public.departments d on d.code = e.department_code
      where e.is_active = true and d.is_active = true
        and lower(e.email) = lower(${email})
      limit 1
    `;
    const match = emailMatches[0];
    if (match) {
      return {
        departmentCode: match.department_code,
        displayName: match.display_name,
        id: match.id,
      };
    }
  }

  const normalizedName = normalizeEmployeeAlias(input.employeeName);
  if (normalizedName) {
    const matches = await sql<
      Array<{ department_code: string; display_name: string; id: string }>
    >`
      select distinct e.id, membership.department_code, e.display_name
      from public.employees e
      join public.employee_department_memberships membership
        on membership.employee_id = e.id
      join public.departments d on d.code = membership.department_code
      left join public.employee_aliases a on a.employee_id = e.id
      where e.is_active = true and d.is_active = true
        and membership.department_code = ${input.departmentCode}
        and (
          lower(btrim(e.display_name)) = lower(btrim(${input.employeeName}))
          or a.normalized_alias = ${normalizedName}
        )
    `;
    if (matches.length === 1) {
      const match = matches[0]!;
      return {
        departmentCode: match.department_code,
        displayName: match.display_name,
        id: match.id,
      };
    }
    if (matches.length > 1) return null;
  }

  if (input.departmentCode !== "doctors") return null;
  const candidates = await doctorCandidates(sql);
  const doctorCode = matchDoctorName(input.employeeName, candidates);
  const doctor = candidates.find((candidate) => candidate.code === doctorCode);
  return doctor
    ? {
        departmentCode: "doctors",
        displayName: doctor.displayName,
        id: doctor.employeeId,
      }
    : null;
}

export async function resolveActiveRosterEmployeePostgres(
  sql: PostgresClient,
  input: {
    departmentCode: string;
    employeeEmail: string;
    employeeName: string;
  },
): Promise<ResolvedEmployee | null> {
  return resolveActiveRosterEmployeeFromSql(sql, input);
}

async function backfillRosterLinks(
  sql: PostgresSql,
  employee: RosterEmployee,
): Promise<void> {
  const requests = await sql<
    Array<{
      department_code: string;
      employee_email: string;
      employee_name: string;
      id: string;
    }>
  >`
    select id, employee_name, employee_email, department_code
    from public.leave_requests
    where employee_id is null
      and (
        department_code in ${sql(employee.departmentCodes)}
        or lower(employee_email) = lower(${employee.email ?? ""})
      )
  `;
  for (const request of requests) {
    const resolved = await resolveActiveRosterEmployeeFromSql(sql, {
      departmentCode: request.department_code,
      employeeEmail: request.employee_email,
      employeeName: request.employee_name,
    });
    if (resolved?.id !== employee.id) continue;
    await sql`
      update public.leave_requests
      set employee_id = ${employee.id}
      where id = ${request.id} and employee_id is null
    `;
  }
}

export async function updateRosterEmployeePostgres(
  sql: PostgresClient,
  employeeId: string,
  input: UpdateEmployeeInput,
  actorUserId: string,
): Promise<RosterEmployee> {
  try {
    return await sql.begin(async (transaction) => {
      const lockedRows = await transaction<EmployeeRow[]>`
      select e.id, e.display_name, e.email, e.birth_date, e.department_code,
        dpt.name as department_name, e.is_active, e.archived_at, e.version,
        e.created_at, e.updated_at, d.code as doctor_code, d.specialty,
        array(
          select membership.department_code
          from public.employee_department_memberships membership
          join public.departments department
            on department.code = membership.department_code
          where membership.employee_id = e.id
          order by (membership.department_code = e.department_code) desc,
            lower(department.name)
        ) as department_codes,
        array(
          select department.name
          from public.employee_department_memberships membership
          join public.departments department
            on department.code = membership.department_code
          where membership.employee_id = e.id
          order by (membership.department_code = e.department_code) desc,
            lower(department.name)
        ) as department_names
      from public.employees e
      join public.departments dpt on dpt.code = e.department_code
      left join public.doctors d on d.employee_id = e.id
      where e.id = ${employeeId}
      for update of e
    `;
      const row = lockedRows[0];
      if (!row) {
        throw new EmployeeManagementError(
          "employee_not_found",
          "Employee was not found",
        );
      }
      const beforeAliases = await aliasesByEmployee(transaction, [employeeId]);
      const before = mapEmployee(row, beforeAliases.get(employeeId) ?? []);
      if (before.version !== input.version) {
        throw new EmployeeManagementError(
          "stale_version",
          "This employee changed in another session. Refresh and try again.",
        );
      }
      const email =
        input.email === undefined ? before.email : normalizeEmail(input.email);
      const birthDate =
        input.birthDate === undefined ? before.birthDate : input.birthDate;
      const isActive = input.isActive ?? before.isActive;
      const birthDateChanged = birthDate !== before.birthDate;
      const emailChanged = email !== before.email;
      const activeChanged = isActive !== before.isActive;
      const departmentCode = input.departmentCode ?? before.departmentCode;
      const departmentChanged = departmentCode !== before.departmentCode;
      if (
        !birthDateChanged &&
        !emailChanged &&
        !activeChanged &&
        !departmentChanged
      )
        return before;

      if (departmentChanged) {
        await assertActiveDepartment(transaction, departmentCode);
        if (
          before.doctorCode ||
          before.departmentCodes.includes("doctors") ||
          departmentCode === "doctors"
        )
          throw new EmployeeManagementError(
            "doctor_department_change",
            "Transfers involving Doctors require a separate schedule review. Other departments can be changed here.",
          );
        const [duplicate] = await transaction<Array<{ exists: boolean }>>`
          select exists(select 1 from public.employees where id <> ${employeeId}
            and department_code=${departmentCode} and lower(display_name)=lower(${before.displayName})) as exists`;
        if (duplicate?.exists)
          throw new EmployeeManagementError(
            "employee_name_exists",
            "An employee with this name already exists in the department",
          );
      }

      if (emailChanged) {
        const duplicateEmails = await transaction<Array<{ exists: boolean }>>`
        select exists(
          select 1
          from public.employees
          where id <> ${employeeId} and lower(email) = lower(${email})
        ) as exists
      `;
        if (duplicateEmails[0]?.exists) {
          throw new EmployeeManagementError(
            "employee_email_exists",
            "An employee with this email address already exists",
          );
        }
      }

      if (departmentChanged || (activeChanged && !isActive)) {
        await backfillRosterLinks(transaction, before);
      }
      const archivedAt = activeChanged
        ? isActive
          ? null
          : new Date().toISOString()
        : before.archivedAt;
      const updatedRows = await transaction<Array<{ id: string }>>`
      update public.employees
      set email = ${email},
        department_code = ${departmentCode},
        birth_date = ${birthDate}::date,
        is_active = ${isActive},
        archived_at = ${archivedAt}::timestamptz,
        version = version + 1,
        updated_by_user_id = ${actorUserId}
      where id = ${employeeId} and version = ${input.version}
      returning id
    `;
      if (updatedRows.length !== 1) {
        throw new EmployeeManagementError(
          "stale_version",
          "This employee changed in another session. Refresh and try again.",
        );
      }
      if (before.doctorCode && activeChanged) {
        await transaction`
        update public.doctors
        set is_active = ${isActive}
        where code = ${before.doctorCode}
      `;
      }

      if (departmentChanged) {
        // Update the primary first so the membership protection trigger permits
        // removing the old primary. Keep every unrelated secondary membership.
        await transaction`insert into public.employee_department_memberships (employee_id,department_code)
          values (${employeeId},${departmentCode}) on conflict (employee_id,department_code) do nothing`;
        await transaction`delete from public.employee_department_memberships
          where employee_id=${employeeId} and department_code=${before.departmentCode}`;
      }
      if (activeChanged || departmentChanged) {
        for (const affectedDepartment of [
          ...new Set([...before.departmentCodes, departmentCode]),
        ].sort()) {
          await synchronizeLegacyStaffCount(transaction, affectedDepartment);
        }
      }
      const updated = await getRosterEmployeeFromSql(transaction, employeeId);
      if (!updated) throw new Error("Updated employee could not be read back");
      await recordAction(
        transaction,
        employeeId,
        activeChanged ? (isActive ? "restore" : "archive") : "update",
        actorUserId,
        before,
        updated,
      );
      return updated;
    });
  } catch (error) {
    if (error instanceof EmployeeManagementError) throw error;
    translateEmployeeUniqueViolation(error);
  }
}

export async function archiveRosterEmployeePostgres(
  sql: PostgresClient,
  employeeId: string,
  version: number,
  actorUserId: string,
): Promise<RosterEmployee> {
  return updateRosterEmployeePostgres(
    sql,
    employeeId,
    { isActive: false, version },
    actorUserId,
  );
}
