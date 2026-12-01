import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import postgres from "postgres";

import {
  DEPARTMENT_DEFINITIONS,
  parseEmployeeWorkbook,
} from "./employee-roster-import-lib.mjs";

const projectRoot = path.resolve(import.meta.dirname, "..");
for (const fileName of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(path.join(projectRoot, fileName));
    break;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

function parseArguments(values) {
  const options = {
    apply: false,
    blankJobDepartment: null,
    confirm: null,
    file: null,
    secondaryDepartments: new Map(),
    verify: false,
  };
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (value === "--apply") options.apply = true;
    else if (value === "--verify") options.verify = true;
    else if (value === "--file") options.file = values[++index] ?? null;
    else if (value === "--confirm") options.confirm = values[++index] ?? null;
    else if (value === "--blank-job-department") {
      options.blankJobDepartment = values[++index] ?? null;
    } else if (value === "--secondary-department") {
      const assignment = values[++index] ?? "";
      const separator = assignment.lastIndexOf("=");
      if (separator < 1 || separator === assignment.length - 1) {
        throw new Error("--secondary-department must use email=department.");
      }
      const email = assignment.slice(0, separator).trim().toLowerCase();
      const departmentCode = assignment
        .slice(separator + 1)
        .trim()
        .toLowerCase();
      const current = options.secondaryDepartments.get(email) ?? [];
      if (!current.includes(departmentCode)) current.push(departmentCode);
      options.secondaryDepartments.set(email, current);
    } else throw new Error(`Unknown argument: ${value}`);
  }
  if (!options.file) throw new Error("--file <Document.xls> is required.");
  if (options.apply && options.verify) {
    throw new Error("--apply and --verify cannot be used together.");
  }
  return options;
}

function readLegacyWorkbook(filePath) {
  if (process.platform !== "win32") {
    throw new Error("Legacy .xls reading currently requires Windows.");
  }
  const windowsDirectory = process.env.WINDIR ?? "C:\\Windows";
  const powershell = path.join(
    windowsDirectory,
    "SysWOW64",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const helper = path.join(projectRoot, "scripts", "inspect-document-xls.ps1");
  const result = spawnSync(
    powershell,
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      helper,
      "-Path",
      path.resolve(filePath),
    ],
    { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 },
  );
  if (result.error) {
    throw new Error(
      `The legacy Excel reader could not start: ${result.error.message}`,
    );
  }
  if (result.status !== 0) {
    throw new Error(
      String(result.stderr ?? "").trim() || "The legacy Excel reader failed.",
    );
  }
  try {
    return JSON.parse(String(result.stdout ?? "").trim());
  } catch {
    throw new Error(
      `The legacy Excel reader returned invalid JSON: ${result.stdout}`,
    );
  }
}

function databaseClient() {
  const databaseUrl = process.env.SUPABASE_DATABASE_URL?.trim();
  if (!databaseUrl) throw new Error("SUPABASE_DATABASE_URL is required.");
  const hostname = new URL(databaseUrl).hostname.toLowerCase();
  const isLocal = [
    "localhost",
    "127.0.0.1",
    "::1",
    "[::1]",
    "host.docker.internal",
  ].includes(hostname);
  const encodedCa = process.env.SUPABASE_CA_CERT_BASE64?.trim();
  return postgres(databaseUrl, {
    connect_timeout: 10,
    idle_timeout: 5,
    max: 1,
    prepare: false,
    ssl: isLocal
      ? false
      : encodedCa
        ? {
            ca: Buffer.from(encodedCa, "base64").toString("utf8"),
            rejectUnauthorized: true,
            servername: hostname,
          }
        : "require",
  });
}

const resetTables = [
  "notification_outbox",
  "approval_actions",
  "leave_request_status_history",
  "leave_request_date_changes",
  "annual_leave_ledger",
  "annual_leave_request_dates",
  "leave_requests",
  "annual_leave_accounts",
  "doctor_schedule_entries",
  "doctor_aliases",
  "employee_aliases",
  "doctors",
  "employee_roster_actions",
  "employee_department_memberships",
  "employees",
];

const preservedTables = [
  "users",
  "departments",
  "department_limits",
  "workflow_preferences",
  "calendar_preferences",
  "department_manager_assignments",
  "department_manager_assignment_events",
];

async function tableRows(sql, tableName) {
  const rows = await sql.unsafe(
    `select to_jsonb(row_data) as value from public.${tableName} row_data order by to_jsonb(row_data)::text`,
  );
  return rows.map((row) => row.value);
}

async function snapshotDatabase(sql) {
  const tables = {};
  for (const tableName of [...resetTables, ...preservedTables]) {
    tables[tableName] = await tableRows(sql, tableName);
  }
  const resetState = Object.fromEntries(
    resetTables.map((tableName) => [tableName, tables[tableName]]),
  );
  return {
    counts: Object.fromEntries(
      Object.entries(tables).map(([tableName, rows]) => [
        tableName,
        rows.length,
      ]),
    ),
    stateHash: createHash("sha256")
      .update(JSON.stringify(resetState), "utf8")
      .digest("hex"),
    tables,
  };
}

function confirmationToken(snapshot, roster) {
  return `REPLACE-${snapshot.stateHash.slice(0, 12)}-${roster.digest.slice(0, 12)}-${roster.employees.length}`;
}

function printPreview(snapshot, roster, token) {
  console.log("Roster replacement preview");
  console.log(`  Source employees: ${roster.employees.length}`);
  console.log(`  Source department memberships: ${roster.membershipCount}`);
  console.log(
    `  Source rows intentionally excluded: ${roster.excludedRows.length}`,
  );
  console.log(`  Source doctors: ${roster.counts.doctors}`);
  console.log(`  Existing employees to replace: ${snapshot.counts.employees}`);
  console.log(
    `  Existing requests to clear: ${snapshot.counts.leave_requests}`,
  );
  console.log(
    `  Existing approval/history rows to clear: ${
      snapshot.counts.approval_actions +
      snapshot.counts.leave_request_status_history +
      snapshot.counts.leave_request_date_changes
    }`,
  );
  console.log(`  Login accounts preserved: ${snapshot.counts.users}`);
  console.log(`  New department counts: ${JSON.stringify(roster.counts)}`);
  console.log("  Doctor schedules imported: 0 (not present in workbook)");
  for (const warning of roster.warnings) console.warn(`  WARNING: ${warning}`);
  console.log(`Confirmation token: ${token}`);
}

async function verifyLiveRoster(sql, roster) {
  const departmentRows = await sql`
    select membership.department_code,
      count(*)::integer as employee_count
    from public.employee_department_memberships membership
    join public.employees employee on employee.id = membership.employee_id
    where employee.is_active is true
    group by membership.department_code
    order by membership.department_code
  `;
  const departmentCounts = Object.fromEntries(
    departmentRows.map((row) => [row.department_code, row.employee_count]),
  );
  const expectedEmails = roster.employees.map((employee) => employee.email);
  const expectedMemberships = roster.employees.flatMap((employee) =>
    employee.departmentCodes.map(
      (departmentCode) => `${employee.email}|${departmentCode}`,
    ),
  );
  const [checks] = await sql`
    select
      (select count(*)::integer from public.employees) as employees,
      (select count(*)::integer
        from public.employee_department_memberships) as memberships,
      (select count(*)::integer from public.doctors) as doctors,
      (select count(*)::integer from public.leave_requests) as requests,
      (select count(*)::integer from public.doctor_schedule_entries)
        as schedules,
      (select count(*)::integer from public.doctor_schedule_entries
        where weekday = 5) as friday_schedules,
      (select count(*)::integer from public.users) as users,
      (select count(*)::integer from public.departments
        where code = 'administration') as removed_department,
      (select count(*)::integer from public.employees
        where email like '%@example.test'
          or display_name ilike '%sample%') as placeholders,
      (select count(*)::integer from public.employees
        where email <> lower(btrim(email))
          or display_name <> btrim(display_name)) as unnormalized,
      (select count(*)::integer from public.employees employee
        where not (employee.email = any(${expectedEmails}::text[])))
        as unexpected,
      (select count(*)::integer
        from unnest(${expectedEmails}::text[]) wanted(email)
        where not exists (
          select 1 from public.employees employee
          where employee.email = wanted.email
        )) as missing,
      (select count(*)::integer
        from public.employee_department_memberships membership
        join public.employees employee on employee.id = membership.employee_id
        where not (
          (employee.email || '|' || membership.department_code) =
          any(${expectedMemberships}::text[])
        )) as unexpected_memberships,
      (select count(*)::integer
        from unnest(${expectedMemberships}::text[]) wanted(membership)
        where not exists (
          select 1
          from public.employee_department_memberships actual
          join public.employees employee on employee.id = actual.employee_id
          where employee.email || '|' || actual.department_code =
            wanted.membership
        )) as missing_memberships,
      (select count(*)::integer
        from public.department_limits department_limit
        where department_limit.staff_count <> (
          select count(*)
          from public.employee_department_memberships membership
          join public.employees employee on employee.id = membership.employee_id
          where membership.department_code = department_limit.department_code
            and employee.is_active is true
        )) as staff_count_mismatches,
      (select count(*)::integer from public.employees employee
        where not exists (
          select 1 from public.employee_department_memberships membership
          where membership.employee_id = employee.id
            and membership.department_code = employee.department_code
        )) as primary_membership_mismatches,
      (select count(*)::integer from public.departments department
        where department.is_active is true
          and not exists (
            select 1 from public.department_manager_assignments assignment
            where assignment.department_code = department.code
          )) as manager_assignment_mismatches,
      (select count(*)::integer from public.doctors doctor
        join public.employees employee on employee.id = doctor.employee_id
        where employee.department_code <> 'doctors'
          or employee.is_active is not true
          or doctor.is_active is not true) as doctor_link_mismatches,
      (select count(*)::integer from public.employees employee
        where not exists (
          select 1 from public.annual_leave_accounts account
          where account.employee_id = employee.id
            and account.leave_year = extract(year from current_date)::integer
            and account.entitlement_days = 21
        )) as annual_account_mismatches
  `;
  const issues = [];
  if (checks.employees !== roster.employees.length) {
    issues.push(`employees=${checks.employees}`);
  }
  if (checks.memberships !== roster.membershipCount) {
    issues.push(`memberships=${checks.memberships}`);
  }
  if (checks.doctors !== roster.counts.doctors) {
    issues.push(`doctors=${checks.doctors}`);
  }
  for (const [departmentCode, expected] of Object.entries(roster.counts)) {
    if ((departmentCounts[departmentCode] ?? 0) !== expected) {
      issues.push(
        `${departmentCode}=${departmentCounts[departmentCode] ?? 0} (expected ${expected})`,
      );
    }
  }
  for (const field of [
    "requests",
    "removed_department",
    "friday_schedules",
    "placeholders",
    "unnormalized",
    "unexpected",
    "missing",
    "unexpected_memberships",
    "missing_memberships",
    "staff_count_mismatches",
    "primary_membership_mismatches",
    "manager_assignment_mismatches",
    "doctor_link_mismatches",
    "annual_account_mismatches",
  ]) {
    if (checks[field] !== 0) issues.push(`${field}=${checks[field]}`);
  }
  if (issues.length > 0) {
    throw new Error(`Live roster verification failed: ${issues.join(", ")}`);
  }
  return {
    departmentCounts,
    doctors: checks.doctors,
    employees: checks.employees,
    memberships: checks.memberships,
    schedules: checks.schedules,
    users: checks.users,
  };
}

async function insertRoster(transaction, roster, actorUserId, sourceName) {
  await transaction`
    delete from public.departments
    where code = 'administration'
  `;

  for (const department of DEPARTMENT_DEFINITIONS) {
    await transaction`
      insert into public.departments (code, name, is_active)
      values (${department.code}, ${department.name}, true)
      on conflict (code) do update set name = excluded.name, is_active = true
    `;
    await transaction`
      insert into public.department_limits (
        department_code, max_away_per_day, warning_at, color, staff_count
      ) values (
        ${department.code}, ${department.maxAwayPerDay},
        ${department.warningAt}, ${department.color}, 0
      )
      on conflict (department_code) do update set
        color = excluded.color
    `;
  }

  for (const employee of roster.employees) {
    const employeeId = randomUUID();
    employee.employeeId = employeeId;
    await transaction`
      insert into public.employees (
        id, display_name, email, department_code,
        created_by_user_id, updated_by_user_id
      ) values (
        ${employeeId}, ${employee.displayName}, ${employee.email},
        ${employee.departmentCode}, ${actorUserId}, ${actorUserId}
      )
    `;
    for (const departmentCode of employee.departmentCodes) {
      await transaction`
        insert into public.employee_department_memberships (
          employee_id, department_code
        ) values (${employeeId}, ${departmentCode})
        on conflict (employee_id, department_code) do nothing
      `;
    }
    for (const alias of employee.aliases) {
      await transaction`
        insert into public.employee_aliases (
          employee_id, alias, normalized_alias
        ) values (
          ${employeeId}, ${alias.alias}, ${alias.normalizedAlias}
        ) on conflict (employee_id, normalized_alias) do nothing
      `;
    }
    await transaction`
      insert into public.employee_roster_actions (
        id, employee_id, action, actor_user_id, after_snapshot
      ) values (
        ${randomUUID()}, ${employeeId}, 'create', ${actorUserId},
        ${JSON.stringify({
          departmentCode: employee.departmentCode,
          departmentCodes: employee.departmentCodes,
          displayName: employee.displayName,
          email: employee.email,
          importSource: sourceName,
          isActive: true,
        })}
      )
    `;
  }

  for (const employee of roster.employees) {
    if (employee.departmentCode !== "doctors") continue;
    await transaction`
      insert into public.doctors (
        code, display_name, specialty, source_note, employee_id
      ) values (
        ${employee.doctorCode}, ${employee.displayName}, ${employee.specialty},
        'Imported from the employee roster; weekly schedule was not provided.',
        ${employee.employeeId}
      )
    `;
    for (const alias of employee.doctorAliases) {
      await transaction`
        insert into public.doctor_aliases (normalized_alias, doctor_code)
        values (${alias}, ${employee.doctorCode})
        on conflict (normalized_alias) do nothing
      `;
    }
  }

  await transaction`
    update public.department_limits department_limit
    set staff_count = (
      select count(*)::integer
      from public.employee_department_memberships membership
      join public.employees employee on employee.id = membership.employee_id
      where membership.department_code = department_limit.department_code
        and employee.is_active is true
    )
  `;
}

async function applyReplacement(sql, options, roster, expectedToken) {
  return sql.begin(async (transaction) => {
    await transaction`select pg_advisory_xact_lock(hashtext('leave-calendar-roster-replacement'))`;
    await transaction.unsafe(
      `lock table ${resetTables.map((table) => `public.${table}`).join(", ")} in access exclusive mode`,
    );
    const current = await snapshotDatabase(transaction);
    const currentToken = confirmationToken(current, roster);
    if (currentToken !== expectedToken) {
      throw new Error(
        `Database state changed after preview. Run the dry-run again. Expected ${expectedToken}, now ${currentToken}.`,
      );
    }
    const directors = await transaction`
      select id, email from public.users
      where role = 'director' and is_active is true
      order by created_at, id
    `;
    if (directors.length === 0) {
      throw new Error(
        "At least one active director account must be preserved.",
      );
    }

    const backupDirectory = path.join(projectRoot, ".local-backups");
    await mkdir(backupDirectory, { recursive: true });
    const timestamp = new Date().toISOString().replace(/[:.]/gu, "-");
    const backupPath = path.join(
      backupDirectory,
      `before-roster-replacement-${timestamp}.json`,
    );
    await writeFile(
      backupPath,
      `${JSON.stringify(
        {
          createdAt: new Date().toISOString(),
          sourceFile: path.basename(options.file),
          stateHash: current.stateHash,
          tables: current.tables,
        },
        null,
        2,
      )}\n`,
      { encoding: "utf8", flag: "wx" },
    );

    await transaction.unsafe(`
      create temporary table preserved_account_notifications
      on commit drop
      as select * from public.notification_outbox
      where leave_request_id is null
    `);
    await transaction.unsafe(
      `truncate table ${resetTables.map((table) => `public.${table}`).join(", ")} restart identity`,
    );
    await transaction.unsafe(`
      insert into public.notification_outbox
      select * from preserved_account_notifications
    `);
    await insertRoster(
      transaction,
      roster,
      directors[0].id,
      path.basename(options.file),
    );
    const verification = await snapshotDatabase(transaction);
    if (
      verification.counts.employees !== roster.employees.length ||
      verification.counts.employee_department_memberships !==
        roster.membershipCount ||
      verification.counts.doctors !== roster.counts.doctors ||
      verification.counts.leave_requests !== 0 ||
      verification.counts.annual_leave_accounts !== roster.employees.length
    ) {
      throw new Error(
        `Post-import verification failed: ${JSON.stringify(verification.counts)}`,
      );
    }
    return { backupPath, counts: verification.counts };
  });
}

const options = parseArguments(process.argv.slice(2));
const workbook = readLegacyWorkbook(options.file);
const roster = parseEmployeeWorkbook(workbook, {
  blankJobDepartment: options.blankJobDepartment,
  secondaryDepartments: options.secondaryDepartments,
});
const sql = databaseClient();
try {
  if (options.verify) {
    const verified = await verifyLiveRoster(sql, roster);
    console.log(`Live roster verified: ${JSON.stringify(verified)}`);
  } else {
    const snapshot = await snapshotDatabase(sql);
    const token = confirmationToken(snapshot, roster);
    printPreview(snapshot, roster, token);
    if (!options.apply) {
      console.log("Dry-run only. No database rows were changed.");
    } else {
      if (!options.confirm || options.confirm !== token) {
        throw new Error(`Apply requires --confirm ${token}`);
      }
      const result = await applyReplacement(
        sql,
        options,
        roster,
        options.confirm,
      );
      console.log(`Backup written: ${result.backupPath}`);
      console.log(
        `Roster replacement committed: ${JSON.stringify(result.counts)}`,
      );
    }
  }
} finally {
  await sql.end({ timeout: 5 });
}
