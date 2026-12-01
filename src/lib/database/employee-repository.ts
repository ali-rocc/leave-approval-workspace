import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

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
import {
  EmployeeManagementError,
  type EmployeeManagementErrorCode,
} from "@/lib/database/management-errors";
import type { PostgresClient } from "@/lib/database/postgres";
import {
  archiveRosterEmployeePostgres,
  createRosterEmployeePostgres,
  getRosterEmployeePostgres,
  listEmployeeDepartmentsPostgres,
  listRosterEmployeesPostgres,
  resolveActiveRosterEmployeePostgres,
  updateRosterEmployeePostgres,
} from "@/lib/database/postgres-employee-repository";
import { isPostgresDatabase } from "@/lib/database/runtime-database";

export { EmployeeManagementError } from "@/lib/database/management-errors";

export type { EmployeeManagementErrorCode };

interface EmployeeRow {
  archived_at: string | null;
  birth_date: string | null;
  created_at: string;
  department_code: string;
  department_name: string;
  display_name: string;
  doctor_code: string | null;
  email: string | null;
  id: string;
  is_active: number;
  specialty: string | null;
  updated_at: string;
  version: number;
}

interface ResolvedEmployee {
  departmentCode: string;
  displayName: string;
  id: string;
}

const employeeProjectionSql = `
  select e.id, e.display_name, e.email, e.birth_date, e.department_code,
    dpt.name as department_name, e.is_active, e.archived_at, e.version,
    e.created_at, e.updated_at, d.code as doctor_code, d.specialty
  from employees e
  join departments dpt on dpt.code = e.department_code
  left join doctors d on d.employee_id = e.id
`;

function aliasesForEmployee(
  database: DatabaseSync,
  employeeId: string,
): string[] {
  return (
    database
      .prepare(
        `
          select alias
          from employee_aliases
          where employee_id = ?
          order by alias collate nocase
        `,
      )
      .all(employeeId) as unknown as Array<{ alias: string }>
  ).map(({ alias }) => alias);
}

function mapEmployee(database: DatabaseSync, row: EmployeeRow): RosterEmployee {
  return {
    aliases: aliasesForEmployee(database, row.id),
    archivedAt: row.archived_at,
    birthDate: row.birth_date,
    createdAt: row.created_at,
    departmentCode: row.department_code,
    departmentCodes: [row.department_code],
    departmentName: row.department_name,
    departmentNames: [row.department_name],
    displayName: row.display_name,
    doctorCode: row.doctor_code,
    email: row.email,
    id: row.id,
    isActive: row.is_active === 1,
    specialty: row.specialty,
    updatedAt: row.updated_at,
    version: row.version,
  };
}

function findEmployeeRow(
  database: DatabaseSync,
  employeeId: string,
): EmployeeRow | undefined {
  return database
    .prepare(`${employeeProjectionSql} where e.id = ?`)
    .get(employeeId) as unknown as EmployeeRow | undefined;
}

export function getRosterEmployee(
  database: DatabaseSync,
  employeeId: string,
): RosterEmployee | null;
export function getRosterEmployee(
  database: PostgresClient,
  employeeId: string,
): Promise<RosterEmployee | null>;
export function getRosterEmployee(
  database: DatabaseSync | PostgresClient,
  employeeId: string,
): RosterEmployee | null | Promise<RosterEmployee | null>;
export function getRosterEmployee(
  database: DatabaseSync | PostgresClient,
  employeeId: string,
): RosterEmployee | null | Promise<RosterEmployee | null> {
  if (isPostgresDatabase(database)) {
    return getRosterEmployeePostgres(database, employeeId);
  }
  const row = findEmployeeRow(database, employeeId);
  return row ? mapEmployee(database, row) : null;
}

export function listRosterEmployees(database: DatabaseSync): RosterEmployee[];
export function listRosterEmployees(
  database: PostgresClient,
): Promise<RosterEmployee[]>;
export function listRosterEmployees(
  database: DatabaseSync | PostgresClient,
): RosterEmployee[] | Promise<RosterEmployee[]>;
export function listRosterEmployees(
  database: DatabaseSync | PostgresClient,
): RosterEmployee[] | Promise<RosterEmployee[]> {
  if (isPostgresDatabase(database)) {
    return listRosterEmployeesPostgres(database);
  }
  const rows = database
    .prepare(
      `${employeeProjectionSql}
       order by e.is_active desc, dpt.name, e.display_name collate nocase`,
    )
    .all() as unknown as EmployeeRow[];
  return rows.map((row) => mapEmployee(database, row));
}

export function listEmployeeDepartments(
  database: DatabaseSync,
): EmployeeDepartment[];
export function listEmployeeDepartments(
  database: PostgresClient,
): Promise<EmployeeDepartment[]>;
export function listEmployeeDepartments(
  database: DatabaseSync | PostgresClient,
): EmployeeDepartment[] | Promise<EmployeeDepartment[]>;
export function listEmployeeDepartments(
  database: DatabaseSync | PostgresClient,
): EmployeeDepartment[] | Promise<EmployeeDepartment[]> {
  if (isPostgresDatabase(database)) {
    return listEmployeeDepartmentsPostgres(database);
  }
  return database
    .prepare(
      `
        select code, name
        from departments
        where is_active = 1
        order by name
      `,
    )
    .all() as unknown as EmployeeDepartment[];
}

function normalizeEmail(value: string | null | undefined): string | null {
  const normalized = value?.trim().toLowerCase() ?? "";
  return normalized || null;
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

function availableDoctorCode(
  database: DatabaseSync,
  displayName: string,
): string {
  const base = doctorCodeBase(displayName);
  let code = base;
  let suffix = 2;
  const exists = database.prepare("select 1 from doctors where code = ?");
  while (exists.get(code)) {
    code = `${base.slice(0, 58)}_${suffix}`;
    suffix += 1;
  }
  return code;
}

interface EmployeeIdentityMatch {
  department_code: string;
  display_name: string;
  email: string | null;
  id: string;
  is_active: number;
}

function assertActiveDepartment(
  database: DatabaseSync,
  departmentCode: string,
): void {
  const department = database
    .prepare("select is_active from departments where code = ?")
    .get(departmentCode) as { is_active: number } | undefined;
  if (!department || department.is_active !== 1) {
    throw new EmployeeManagementError(
      "department_not_found",
      "The selected department is missing or inactive",
    );
  }
}

function findEmployeeIdentityMatches(
  database: DatabaseSync,
  departmentCode: string,
  displayName: string,
  email: string | null,
): {
  emailMatch: EmployeeIdentityMatch | undefined;
  nameMatch: EmployeeIdentityMatch | undefined;
} {
  const rows = database
    .prepare(
      `
        select id, display_name, email, department_code, is_active
        from employees
        where (? is not null and lower(email) = lower(?))
           or (department_code = ? and lower(display_name) = lower(?))
        order by id
      `,
    )
    .all(
      email,
      email,
      departmentCode,
      displayName,
    ) as unknown as EmployeeIdentityMatch[];
  const normalizedEmail = email?.toLowerCase() ?? null;
  const normalizedName = displayName.toLowerCase();

  return {
    emailMatch: normalizedEmail
      ? rows.find((row) => row.email?.toLowerCase() === normalizedEmail)
      : undefined,
    nameMatch: rows.find(
      (row) =>
        row.department_code === departmentCode &&
        row.display_name.toLowerCase() === normalizedName,
    ),
  };
}

function insertEmployeeAliases(
  database: DatabaseSync,
  employeeId: string,
  aliases: readonly string[],
): void {
  const insert = database.prepare(
    `
      insert or ignore into employee_aliases (
        employee_id, alias, normalized_alias
      ) values (?, ?, ?)
    `,
  );
  const normalizedSeen = new Set<string>();
  for (const rawAlias of aliases) {
    const alias = rawAlias.trim();
    const normalized = normalizeEmployeeAlias(alias);
    if (!alias || !normalized || normalizedSeen.has(normalized)) continue;
    normalizedSeen.add(normalized);
    insert.run(employeeId, alias, normalized);
  }
}

function insertDoctorAliases(
  database: DatabaseSync,
  doctorCode: string,
  aliases: readonly string[],
): void {
  const insert = database.prepare(
    "insert into doctor_aliases (normalized_alias, doctor_code) values (?, ?)",
  );
  const seen = new Set<string>();
  for (const rawAlias of aliases) {
    const normalized = normalizeDoctorName(rawAlias);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    const owner = database
      .prepare(
        "select doctor_code from doctor_aliases where normalized_alias = ?",
      )
      .get(normalized) as { doctor_code: string } | undefined;
    if (owner && owner.doctor_code !== doctorCode) {
      throw new EmployeeManagementError(
        "doctor_alias_exists",
        `The doctor alias "${rawAlias.trim()}" already belongs to another doctor`,
      );
    }
    if (!owner) insert.run(normalized, doctorCode);
  }
}

function synchronizeLegacyStaffCount(
  database: DatabaseSync,
  departmentCode: string,
): void {
  database
    .prepare(
      `
        update department_limits
        set staff_count = max(1, (
          select count(*) from employees
          where department_code = ? and is_active = 1
        ))
        where department_code = ?
      `,
    )
    .run(departmentCode, departmentCode);
}

function recordAction(
  database: DatabaseSync,
  employeeId: string,
  action: "archive" | "create" | "restore" | "update",
  actorUserId: string,
  before: RosterEmployee | null,
  after: RosterEmployee | null,
): void {
  database
    .prepare(
      `
        insert into employee_roster_actions (
          id, employee_id, action, actor_user_id, before_snapshot,
          after_snapshot
        ) values (?, ?, ?, ?, ?, ?)
      `,
    )
    .run(
      randomUUID(),
      employeeId,
      action,
      actorUserId,
      before ? JSON.stringify(before) : null,
      after ? JSON.stringify(after) : null,
    );
}

export function createRosterEmployee(
  database: DatabaseSync,
  input: CreateEmployeeInput,
  actorUserId: string,
): RosterEmployee;
export function createRosterEmployee(
  database: PostgresClient,
  input: CreateEmployeeInput,
  actorUserId: string,
): Promise<RosterEmployee>;
export function createRosterEmployee(
  database: DatabaseSync | PostgresClient,
  input: CreateEmployeeInput,
  actorUserId: string,
): RosterEmployee | Promise<RosterEmployee>;
export function createRosterEmployee(
  database: DatabaseSync | PostgresClient,
  input: CreateEmployeeInput,
  actorUserId: string,
): RosterEmployee | Promise<RosterEmployee> {
  if (isPostgresDatabase(database)) {
    return createRosterEmployeePostgres(database, input, actorUserId);
  }
  const displayName = input.displayName.trim();
  const email = normalizeEmail(input.email);

  database.exec("begin immediate");
  try {
    assertActiveDepartment(database, input.departmentCode);
    const { emailMatch, nameMatch } = findEmployeeIdentityMatches(
      database,
      input.departmentCode,
      displayName,
      email,
    );

    if (emailMatch?.is_active === 1) {
      throw new EmployeeManagementError(
        "employee_email_exists",
        "An employee with this email address already exists",
      );
    }
    if (nameMatch && nameMatch.id !== emailMatch?.id) {
      throw new EmployeeManagementError(
        "employee_name_exists",
        nameMatch.is_active === 1
          ? "An employee with this name already exists in the department"
          : "An archived employee with this name already exists in the department. Restore that record from the archived employee list.",
      );
    }
    if (!emailMatch && nameMatch) {
      throw new EmployeeManagementError(
        "employee_name_exists",
        nameMatch.is_active === 1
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

      const row = findEmployeeRow(database, emailMatch.id);
      if (!row) {
        throw new EmployeeManagementError(
          "employee_not_found",
          "Archived employee was not found",
        );
      }
      const before = mapEmployee(database, row);
      const result = database
        .prepare(
          `
            update employees
            set display_name = ?, email = ?, birth_date = ?, is_active = 1,
              archived_at = null, version = version + 1,
              updated_by_user_id = ?
            where id = ? and version = ? and is_active = 0
          `,
        )
        .run(
          displayName,
          email,
          input.birthDate ?? null,
          actorUserId,
          before.id,
          before.version,
        );
      if (result.changes !== 1) {
        throw new EmployeeManagementError(
          "stale_version",
          "This employee changed in another session. Refresh and try again.",
        );
      }

      insertEmployeeAliases(database, before.id, aliases);
      if (before.doctorCode) {
        database
          .prepare(
            `
              update doctors
              set display_name = ?, specialty = ?, is_active = 1
              where code = ?
            `,
          )
          .run(
            displayName,
            input.specialty ?? before.specialty ?? "General Dentistry",
            before.doctorCode,
          );
        insertDoctorAliases(database, before.doctorCode, aliases);
      } else if (input.departmentCode === "doctors") {
        const doctorCode = availableDoctorCode(database, displayName);
        database
          .prepare(
            `
              insert into doctors (
                code, display_name, specialty, source_note, is_active,
                employee_id
              ) values (?, ?, ?, ?, 1, ?)
            `,
          )
          .run(
            doctorCode,
            displayName,
            input.specialty ?? "General Dentistry",
            "Restored through the director employee roster. Configure attendance in Doctor schedules.",
            before.id,
          );
        insertDoctorAliases(database, doctorCode, aliases);
      }

      for (const departmentCode of new Set([
        ...before.departmentCodes,
        input.departmentCode,
      ])) {
        synchronizeLegacyStaffCount(database, departmentCode);
      }
      let restored = getRosterEmployee(database, before.id);
      if (!restored) {
        throw new Error("Restored employee could not be read back");
      }
      backfillRosterLinks(database, restored);
      restored = getRosterEmployee(database, before.id);
      if (!restored) {
        throw new Error("Restored employee could not be read back");
      }
      recordAction(
        database,
        before.id,
        "restore",
        actorUserId,
        before,
        restored,
      );
      database.exec("commit");
      return restored;
    }

    const employeeId = randomUUID();
    database
      .prepare(
        `
          insert into employees (
            id, display_name, email, birth_date, department_code, created_by_user_id,
            updated_by_user_id
          ) values (?, ?, ?, ?, ?, ?, ?)
        `,
      )
      .run(
        employeeId,
        displayName,
        email,
        input.birthDate ?? null,
        input.departmentCode,
        actorUserId,
        actorUserId,
      );

    insertEmployeeAliases(database, employeeId, aliases);

    if (input.departmentCode === "doctors") {
      const doctorCode = availableDoctorCode(database, displayName);
      database
        .prepare(
          `
            insert into doctors (
              code, display_name, specialty, source_note, is_active,
              employee_id
            ) values (?, ?, ?, ?, 1, ?)
          `,
        )
        .run(
          doctorCode,
          displayName,
          input.specialty ?? "General Dentistry",
          "Added through the director employee roster. Configure attendance in Doctor schedules.",
          employeeId,
        );
      insertDoctorAliases(database, doctorCode, aliases);
    }

    synchronizeLegacyStaffCount(database, input.departmentCode);
    let created = getRosterEmployee(database, employeeId);
    if (!created) throw new Error("Created employee could not be read back");
    backfillRosterLinks(database, created);
    created = getRosterEmployee(database, employeeId);
    if (!created) throw new Error("Created employee could not be read back");
    recordAction(database, employeeId, "create", actorUserId, null, created);
    database.exec("commit");
    return created;
  } catch (error) {
    database.exec("rollback");
    throw error;
  }
}

function doctorCandidates(
  database: DatabaseSync,
): Array<DoctorNameCandidate & { employeeId: string }> {
  const doctors = database
    .prepare(
      `
        select d.code, d.display_name, d.employee_id
        from doctors d
        join employees e on e.id = d.employee_id
        join departments dpt on dpt.code = e.department_code
        where d.is_active = 1 and e.is_active = 1 and dpt.is_active = 1
      `,
    )
    .all() as unknown as Array<{
    code: string;
    display_name: string;
    employee_id: string;
  }>;
  const aliases = database
    .prepare("select doctor_code, normalized_alias from doctor_aliases")
    .all() as unknown as Array<{
    doctor_code: string;
    normalized_alias: string;
  }>;
  return doctors.map((doctor) => ({
    aliases: aliases
      .filter((alias) => alias.doctor_code === doctor.code)
      .map((alias) => alias.normalized_alias),
    code: doctor.code,
    displayName: doctor.display_name,
    employeeId: doctor.employee_id,
  }));
}

export function resolveActiveRosterEmployee(
  database: DatabaseSync,
  input: {
    departmentCode: string;
    employeeEmail: string;
    employeeName: string;
  },
): ResolvedEmployee | null;
export function resolveActiveRosterEmployee(
  database: PostgresClient,
  input: {
    departmentCode: string;
    employeeEmail: string;
    employeeName: string;
  },
): Promise<ResolvedEmployee | null>;
export function resolveActiveRosterEmployee(
  database: DatabaseSync | PostgresClient,
  input: {
    departmentCode: string;
    employeeEmail: string;
    employeeName: string;
  },
): ResolvedEmployee | null | Promise<ResolvedEmployee | null>;
export function resolveActiveRosterEmployee(
  database: DatabaseSync | PostgresClient,
  input: {
    departmentCode: string;
    employeeEmail: string;
    employeeName: string;
  },
): ResolvedEmployee | null | Promise<ResolvedEmployee | null> {
  if (isPostgresDatabase(database)) {
    return resolveActiveRosterEmployeePostgres(database, input);
  }
  const email = normalizeEmail(input.employeeEmail);
  if (email) {
    const emailMatch = database
      .prepare(
        `
          select e.id, e.department_code, e.display_name
          from employees e
          join departments d on d.code = e.department_code
          where e.is_active = 1 and d.is_active = 1
            and lower(e.email) = lower(?)
        `,
      )
      .get(email) as
      { department_code: string; display_name: string; id: string } | undefined;
    if (emailMatch) {
      return {
        departmentCode: emailMatch.department_code,
        displayName: emailMatch.display_name,
        id: emailMatch.id,
      };
    }
  }

  const normalizedName = normalizeEmployeeAlias(input.employeeName);
  if (normalizedName) {
    const matches = database
      .prepare(
        `
          select distinct e.id, e.department_code, e.display_name
          from employees e
          join departments d on d.code = e.department_code
          left join employee_aliases a on a.employee_id = e.id
          where e.is_active = 1 and d.is_active = 1
            and e.department_code = ?
            and (
              lower(trim(e.display_name)) = lower(trim(?))
              or a.normalized_alias = ?
            )
        `,
      )
      .all(
        input.departmentCode,
        input.employeeName,
        normalizedName,
      ) as unknown as Array<{
      department_code: string;
      display_name: string;
      id: string;
    }>;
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
  const candidates = doctorCandidates(database);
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

function backfillRosterLinks(
  database: DatabaseSync,
  employee: RosterEmployee,
): void {
  const requests = database
    .prepare(
      `
        select id, employee_name, employee_email, department_code
        from leave_requests
        where employee_id is null
          and (department_code = ? or lower(employee_email) = lower(?))
      `,
    )
    .all(employee.departmentCode, employee.email ?? "") as unknown as Array<{
    department_code: string;
    employee_email: string;
    employee_name: string;
    id: string;
  }>;
  const link = database.prepare(
    "update leave_requests set employee_id = ? where id = ? and employee_id is null",
  );
  for (const request of requests) {
    const resolved = resolveActiveRosterEmployee(database, {
      departmentCode: request.department_code,
      employeeEmail: request.employee_email,
      employeeName: request.employee_name,
    });
    if (resolved?.id === employee.id) link.run(employee.id, request.id);
  }
}

export function updateRosterEmployee(
  database: DatabaseSync,
  employeeId: string,
  input: UpdateEmployeeInput,
  actorUserId: string,
): RosterEmployee;
export function updateRosterEmployee(
  database: PostgresClient,
  employeeId: string,
  input: UpdateEmployeeInput,
  actorUserId: string,
): Promise<RosterEmployee>;
export function updateRosterEmployee(
  database: DatabaseSync | PostgresClient,
  employeeId: string,
  input: UpdateEmployeeInput,
  actorUserId: string,
): RosterEmployee | Promise<RosterEmployee>;
export function updateRosterEmployee(
  database: DatabaseSync | PostgresClient,
  employeeId: string,
  input: UpdateEmployeeInput,
  actorUserId: string,
): RosterEmployee | Promise<RosterEmployee> {
  if (isPostgresDatabase(database)) {
    return updateRosterEmployeePostgres(
      database,
      employeeId,
      input,
      actorUserId,
    );
  }
  database.exec("begin immediate");
  try {
    const row = findEmployeeRow(database, employeeId);
    if (!row) {
      throw new EmployeeManagementError(
        "employee_not_found",
        "Employee was not found",
      );
    }
    const before = mapEmployee(database, row);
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
    ) {
      database.exec("commit");
      return before;
    }

    if (departmentChanged) {
      assertActiveDepartment(database, departmentCode);
      if (
        before.doctorCode ||
        before.departmentCode === "doctors" ||
        departmentCode === "doctors"
      )
        throw new EmployeeManagementError(
          "doctor_department_change",
          "Transfers involving Doctors require a separate schedule review. Other departments can be changed here.",
        );
      if (
        database
          .prepare(
            "select 1 from employees where id <> ? and department_code = ? and lower(display_name) = lower(?)",
          )
          .get(employeeId, departmentCode, before.displayName)
      )
        throw new EmployeeManagementError(
          "employee_name_exists",
          "An employee with this name already exists in the department",
        );
    }

    if (
      emailChanged &&
      database
        .prepare(
          "select 1 from employees where id <> ? and lower(email) = lower(?)",
        )
        .get(employeeId, email)
    ) {
      throw new EmployeeManagementError(
        "employee_email_exists",
        "An employee with this email address already exists",
      );
    }

    if (departmentChanged || (activeChanged && !isActive))
      backfillRosterLinks(database, before);
    const result = database
      .prepare(
        `
          update employees
          set email = ?, department_code = ?, birth_date = ?, is_active = ?, archived_at = ?,
            version = version + 1, updated_by_user_id = ?
          where id = ? and version = ?
        `,
      )
      .run(
        email,
        departmentCode,
        birthDate,
        Number(isActive),
        activeChanged
          ? isActive
            ? null
            : new Date().toISOString()
          : before.archivedAt,
        actorUserId,
        employeeId,
        input.version,
      );
    if (result.changes !== 1) {
      throw new EmployeeManagementError(
        "stale_version",
        "This employee changed in another session. Refresh and try again.",
      );
    }
    if (before.doctorCode && activeChanged) {
      database
        .prepare("update doctors set is_active = ? where code = ?")
        .run(Number(isActive), before.doctorCode);
    }

    if (activeChanged || departmentChanged) {
      for (const affectedDepartment of new Set([
        before.departmentCode,
        departmentCode,
      ]))
        synchronizeLegacyStaffCount(database, affectedDepartment);
    }
    const updated = getRosterEmployee(database, employeeId);
    if (!updated) throw new Error("Updated employee could not be read back");
    recordAction(
      database,
      employeeId,
      activeChanged ? (isActive ? "restore" : "archive") : "update",
      actorUserId,
      before,
      updated,
    );
    database.exec("commit");
    return updated;
  } catch (error) {
    database.exec("rollback");
    throw error;
  }
}

export function archiveRosterEmployee(
  database: DatabaseSync,
  employeeId: string,
  version: number,
  actorUserId: string,
): RosterEmployee;
export function archiveRosterEmployee(
  database: PostgresClient,
  employeeId: string,
  version: number,
  actorUserId: string,
): Promise<RosterEmployee>;
export function archiveRosterEmployee(
  database: DatabaseSync | PostgresClient,
  employeeId: string,
  version: number,
  actorUserId: string,
): RosterEmployee | Promise<RosterEmployee>;
export function archiveRosterEmployee(
  database: DatabaseSync | PostgresClient,
  employeeId: string,
  version: number,
  actorUserId: string,
): RosterEmployee | Promise<RosterEmployee> {
  if (isPostgresDatabase(database)) {
    return archiveRosterEmployeePostgres(
      database,
      employeeId,
      version,
      actorUserId,
    );
  }
  return updateRosterEmployee(
    database,
    employeeId,
    { isActive: false, version },
    actorUserId,
  );
}
