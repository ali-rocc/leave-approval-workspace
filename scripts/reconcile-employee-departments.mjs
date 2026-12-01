import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import postgres from "postgres";

const projectRoot = path.resolve(import.meta.dirname, "..");
const membershipMigrationPath = path.join(
  projectRoot,
  "supabase",
  "migrations",
  "202607280016_employee_department_memberships.sql",
);

for (const fileName of [".env.local", ".env"]) {
  try {
    process.loadEnvFile(path.join(projectRoot, fileName));
    break;
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

function normalizeEmail(value, optionName) {
  const email = String(value ?? "")
    .trim()
    .toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) {
    throw new Error(`${optionName} requires a valid employee email address.`);
  }
  return email;
}

function normalizeDepartment(value, optionName) {
  const departmentCode = String(value ?? "")
    .trim()
    .toLowerCase();
  if (!/^[a-z0-9]+(?:_[a-z0-9]+)*$/u.test(departmentCode)) {
    throw new Error(`${optionName} requires a valid department code.`);
  }
  return departmentCode;
}

function parseEmailDepartment(value, optionName) {
  const separator = String(value ?? "").lastIndexOf("=");
  if (separator <= 0) {
    throw new Error(`${optionName} must use email=department.`);
  }
  return {
    departmentCode: normalizeDepartment(value.slice(separator + 1), optionName),
    email: normalizeEmail(value.slice(0, separator), optionName),
  };
}

function assertUnique(values, key, optionName) {
  const seen = new Set();
  for (const value of values) {
    const identity = key(value);
    if (seen.has(identity)) {
      throw new Error(
        `${optionName} was supplied more than once for ${identity}.`,
      );
    }
    seen.add(identity);
  }
}

function parseArguments(values) {
  const options = {
    addMemberships: [],
    apply: false,
    confirm: null,
    dropDepartments: [],
    moves: [],
    removals: [],
  };
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (value === "--apply") options.apply = true;
    else if (value === "--confirm") options.confirm = values[++index] ?? null;
    else if (value === "--move") {
      options.moves.push(parseEmailDepartment(values[++index], "--move"));
    } else if (value === "--add-membership") {
      options.addMemberships.push(
        parseEmailDepartment(values[++index], "--add-membership"),
      );
    } else if (value === "--remove") {
      options.removals.push(normalizeEmail(values[++index], "--remove"));
    } else if (value === "--drop-department") {
      options.dropDepartments.push(
        normalizeDepartment(values[++index], "--drop-department"),
      );
    } else {
      throw new Error(`Unknown argument: ${value}`);
    }
  }
  if (
    options.moves.length === 0 &&
    options.addMemberships.length === 0 &&
    options.removals.length === 0 &&
    options.dropDepartments.length === 0
  ) {
    throw new Error(
      "At least one roster reconciliation operation is required.",
    );
  }
  assertUnique(options.moves, ({ email }) => email, "--move");
  assertUnique(options.removals, (email) => email, "--remove");
  assertUnique(
    options.addMemberships,
    ({ departmentCode, email }) => `${email}=${departmentCode}`,
    "--add-membership",
  );
  assertUnique(options.dropDepartments, (code) => code, "--drop-department");

  const removals = new Set(options.removals);
  for (const { email } of [...options.moves, ...options.addMemberships]) {
    if (removals.has(email)) {
      throw new Error(`${email} cannot be changed and removed together.`);
    }
  }
  return options;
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
    connect_timeout: 15,
    idle_timeout: 10,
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

function stableHash(value) {
  return createHash("sha256")
    .update(JSON.stringify(value), "utf8")
    .digest("hex");
}

function operationState(options) {
  return {
    addMemberships: [...options.addMemberships].sort((left, right) =>
      `${left.email}=${left.departmentCode}`.localeCompare(
        `${right.email}=${right.departmentCode}`,
      ),
    ),
    dropDepartments: [...options.dropDepartments].sort(),
    moves: [...options.moves].sort((left, right) =>
      left.email.localeCompare(right.email),
    ),
    removals: [...options.removals].sort(),
  };
}

async function tableExists(sql, tableName) {
  const [row] = await sql`
    select to_regclass(${"public." + tableName}) is not null as exists
  `;
  return Boolean(row?.exists);
}

async function tableRows(sql, tableName) {
  const rows = await sql.unsafe(
    `select to_jsonb(row_data) as value from public.${tableName} row_data order by to_jsonb(row_data)::text`,
  );
  return rows.map((row) => row.value);
}

async function databaseSnapshot(sql, options, allowAppliedRemovals = false) {
  const operations = operationState(options);
  const targetEmails = [
    ...new Set([
      ...operations.moves.map(({ email }) => email),
      ...operations.addMemberships.map(({ email }) => email),
      ...operations.removals,
    ]),
  ].sort();
  console.log("Reading guarded roster state...");
  const removalEmails = operations.removals;
  const [state] = await sql`
    select
      coalesce((
        select jsonb_agg(to_jsonb(employee_row) order by lower(employee_row.email))
        from (
          select id, display_name, email, department_code, is_active, version
          from public.employees
          where lower(email) = any(${targetEmails}::text[])
        ) employee_row
      ), '[]'::jsonb) as employees,
      (select count(*)::integer from public.employees) as employee_count,
      (select count(*)::integer from public.users) as user_count,
      (select count(*)::integer from public.doctors) as doctor_count,
      (select count(*)::integer from public.doctor_schedule_entries)
        as schedule_count,
      (select count(*)::integer from public.leave_requests) as request_count,
      coalesce((select jsonb_agg(to_jsonb(department) order by department.code)
        from public.departments department), '[]'::jsonb) as departments,
      coalesce((select jsonb_agg(to_jsonb(employee) order by to_jsonb(employee)::text)
        from public.employees employee), '[]'::jsonb) as employee_rows,
      coalesce((select jsonb_agg(to_jsonb(app_user) order by to_jsonb(app_user)::text)
        from public.users app_user), '[]'::jsonb) as user_rows,
      coalesce((select jsonb_agg(to_jsonb(doctor) order by to_jsonb(doctor)::text)
        from public.doctors doctor), '[]'::jsonb) as doctor_rows,
      coalesce((select jsonb_agg(to_jsonb(schedule) order by to_jsonb(schedule)::text)
        from public.doctor_schedule_entries schedule), '[]'::jsonb)
        as schedule_rows,
      (select count(*)::integer from public.leave_requests request
        where lower(request.employee_email) = any(${removalEmails}::text[])
          or request.employee_id in (
            select employee.id from public.employees employee
            where lower(employee.email) = any(${removalEmails}::text[])
          )) as removal_leave_requests,
      (select count(*)::integer from public.annual_leave_request_dates date_row
        where date_row.employee_id in (
          select employee.id from public.employees employee
          where lower(employee.email) = any(${removalEmails}::text[])
        )) as removal_annual_dates,
      (select count(*)::integer from public.annual_leave_ledger ledger
        where ledger.employee_id in (
          select employee.id from public.employees employee
          where lower(employee.email) = any(${removalEmails}::text[])
        )) as removal_annual_ledger,
      (select count(*)::integer from public.doctors doctor
        where doctor.employee_id in (
          select employee.id from public.employees employee
          where lower(employee.email) = any(${removalEmails}::text[])
        )) as removal_doctor_profiles
  `;
  const employees = state.employees;
  const foundEmails = new Set(
    employees.map(({ email }) => email.toLowerCase()),
  );
  const allowedMissing = allowAppliedRemovals
    ? new Set(operations.removals)
    : new Set();
  const missingEmails = targetEmails.filter(
    (email) => !foundEmails.has(email) && !allowedMissing.has(email),
  );
  if (missingEmails.length > 0) {
    throw new Error(`Employee email not found: ${missingEmails.join(", ")}`);
  }

  const membershipTableExists = await tableExists(
    sql,
    "employee_department_memberships",
  );
  const memberships =
    membershipTableExists && targetEmails.length > 0
      ? await sql`
        select employee.email, membership.department_code
        from public.employee_department_memberships membership
        join public.employees employee on employee.id = membership.employee_id
        where lower(employee.email) in ${sql(targetEmails)}
        order by lower(employee.email), membership.department_code
      `
      : employees.map((employee) => ({
          department_code: employee.department_code,
          email: employee.email,
        }));

  const dependencies = {
    annualDates: Number(state.removal_annual_dates),
    annualLedger: Number(state.removal_annual_ledger),
    doctorProfiles: Number(state.removal_doctor_profiles),
    leaveRequests: Number(state.removal_leave_requests),
  };
  const counts = {
    doctors: Number(state.doctor_count),
    employees: Number(state.employee_count),
    requests: Number(state.request_count),
    schedules: Number(state.schedule_count),
    users: Number(state.user_count),
  };
  const stableState = {
    counts,
    departments: state.departments,
    doctorHash: stableHash(state.doctor_rows),
    employeeHash: stableHash(state.employee_rows),
    employees,
    memberships,
    operations,
    scheduleHash: stableHash(state.schedule_rows),
    userHash: stableHash(state.user_rows),
  };
  return {
    ...stableState,
    dependencies,
    stateHash: stableHash(stableState),
  };
}

function confirmationToken(snapshot) {
  return `RECONCILE-${snapshot.stateHash.slice(0, 20)}-${snapshot.employees.length}`;
}

function assertSafeRemoval(snapshot) {
  const unsafe = Object.entries(snapshot.dependencies).filter(
    ([, count]) => count !== 0,
  );
  if (unsafe.length > 0) {
    throw new Error(
      `Removal targets still own operational data: ${unsafe
        .map(([name, count]) => `${name}=${count}`)
        .join(", ")}. No changes were made.`,
    );
  }
}

function printPreview(snapshot, token) {
  console.log("Employee department reconciliation preview");
  for (const employee of snapshot.employees) {
    const memberships = snapshot.memberships
      .filter(
        ({ email }) => email.toLowerCase() === employee.email.toLowerCase(),
      )
      .map(({ department_code: departmentCode }) => departmentCode)
      .join(", ");
    console.log(
      `  ${employee.display_name} <${employee.email}>: primary=${employee.department_code}; memberships=${memberships}`,
    );
  }
  for (const { email, departmentCode } of snapshot.operations.moves) {
    console.log(`  MOVE ${email} -> ${departmentCode}`);
  }
  for (const { email, departmentCode } of snapshot.operations.addMemberships) {
    console.log(`  ADD MEMBERSHIP ${email} -> ${departmentCode}`);
  }
  for (const email of snapshot.operations.removals) {
    console.log(`  REMOVE ${email}`);
  }
  for (const code of snapshot.operations.dropDepartments) {
    console.log(`  DROP DEPARTMENT ${code}`);
  }
  console.log(
    `  Preserved: users=${snapshot.counts.users}, doctors=${snapshot.counts.doctors}, schedules=${snapshot.counts.schedules}, requests=${snapshot.counts.requests}`,
  );
  console.log(
    `  Removal dependency check: ${JSON.stringify(snapshot.dependencies)}`,
  );
  console.log(`Confirmation token: ${token}`);
}

const backupTables = [
  "users",
  "departments",
  "department_limits",
  "department_manager_assignments",
  "employees",
  "employee_aliases",
  "employee_roster_actions",
  "doctors",
  "doctor_aliases",
  "doctor_schedule_entries",
  "leave_requests",
  "annual_leave_accounts",
  "annual_leave_request_dates",
  "annual_leave_ledger",
];

async function writeBackup(sql, snapshot) {
  const tables = {};
  for (const tableName of backupTables) {
    tables[tableName] = await tableRows(sql, tableName);
  }
  if (await tableExists(sql, "employee_department_memberships")) {
    tables.employee_department_memberships = await tableRows(
      sql,
      "employee_department_memberships",
    );
  }
  const backupDirectory = path.join(projectRoot, ".local-backups");
  await mkdir(backupDirectory, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/gu, "-");
  const backupPath = path.join(
    backupDirectory,
    `before-department-reconciliation-${timestamp}.json`,
  );
  await writeFile(
    backupPath,
    `${JSON.stringify(
      {
        createdAt: new Date().toISOString(),
        stateHash: snapshot.stateHash,
        tables,
      },
      null,
      2,
    )}\n`,
    { encoding: "utf8", flag: "wx" },
  );
  return backupPath;
}

async function expectedMemberships(transaction, options) {
  const expected = new Map();
  for (const { email, departmentCode } of options.moves) {
    expected.set(email, new Set([departmentCode]));
  }
  for (const { email, departmentCode } of options.addMemberships) {
    let departments = expected.get(email);
    if (!departments) {
      const [employee] = await transaction`
        select department_code from public.employees
        where lower(email) = lower(${email})
      `;
      departments = new Set([employee.department_code]);
      expected.set(email, departments);
    }
    departments.add(departmentCode);
  }
  return expected;
}

async function verifyResult(transaction, options, before, expected) {
  const after = await databaseSnapshot(transaction, options, true);
  if (
    Number(after.counts.employees) !==
    Number(before.counts.employees) - options.removals.length
  ) {
    throw new Error("Employee count changed by an unexpected amount.");
  }
  for (const email of options.removals) {
    const [row] = await transaction`
      select count(*)::integer as count from public.employees
      where lower(email) = lower(${email})
    `;
    if (Number(row.count) !== 0) throw new Error(`${email} was not removed.`);
  }
  for (const [email, departmentCodes] of expected) {
    const rows = await transaction`
      select membership.department_code
      from public.employee_department_memberships membership
      join public.employees employee on employee.id = membership.employee_id
      where lower(employee.email) = lower(${email})
      order by membership.department_code
    `;
    const actual = rows.map(({ department_code: code }) => code);
    const wanted = [...departmentCodes].sort();
    if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
      throw new Error(
        `${email} memberships are ${actual.join(", ")}; expected ${wanted.join(", ")}.`,
      );
    }
  }
  for (const code of options.dropDepartments) {
    const [row] = await transaction`
      select count(*)::integer as count from public.departments where code = ${code}
    `;
    if (Number(row.count) !== 0) throw new Error(`${code} was not deleted.`);
  }
  const [integrity] = await transaction`
    select
      (select count(*)::integer from public.employees employee
        where not exists (
          select 1 from public.employee_department_memberships membership
          where membership.employee_id = employee.id
            and membership.department_code = employee.department_code
        )) as missing_primary_memberships,
      (select count(*)::integer from public.department_limits department_limit
        where department_limit.staff_count <> (
          select count(*) from public.employee_department_memberships membership
          join public.employees employee on employee.id = membership.employee_id
          where membership.department_code = department_limit.department_code
            and employee.is_active is true
        )) as staff_count_mismatches
  `;
  if (
    Number(integrity.missing_primary_memberships) !== 0 ||
    Number(integrity.staff_count_mismatches) !== 0
  ) {
    throw new Error(
      `Membership integrity failed: ${JSON.stringify(integrity)}`,
    );
  }
  if (
    after.userHash !== before.userHash ||
    after.doctorHash !== before.doctorHash ||
    after.scheduleHash !== before.scheduleHash ||
    Number(after.counts.requests) !== Number(before.counts.requests)
  ) {
    throw new Error(
      "A preserved account, doctor, schedule, or request changed.",
    );
  }
  const departmentCounts = await transaction`
    select membership.department_code, count(*)::integer as employee_count
    from public.employee_department_memberships membership
    join public.employees employee on employee.id = membership.employee_id
    where employee.is_active is true
    group by membership.department_code
    order by membership.department_code
  `;
  return {
    departmentCounts,
    doctors: Number(after.counts.doctors),
    employees: Number(after.counts.employees),
    requests: Number(after.counts.requests),
    schedules: Number(after.counts.schedules),
    users: Number(after.counts.users),
  };
}

async function applyReconciliation(sql, options, expectedToken) {
  const migrationSql = await readFile(membershipMigrationPath, "utf8");
  return sql.begin(async (transaction) => {
    await transaction`select pg_advisory_xact_lock(hashtext('leave-calendar-department-reconciliation'))`;
    const before = await databaseSnapshot(transaction, options);
    const currentToken = confirmationToken(before);
    if (currentToken !== expectedToken) {
      throw new Error(
        `Database state changed after preview. Run the dry-run again. Expected ${expectedToken}, now ${currentToken}.`,
      );
    }
    assertSafeRemoval(before);
    const backupPath = await writeBackup(transaction, before);

    if (!(await tableExists(transaction, "employee_department_memberships"))) {
      await transaction.unsafe(migrationSql);
    }
    await transaction.unsafe(`
      lock table public.departments, public.department_limits,
        public.employees, public.employee_department_memberships,
        public.employee_aliases, public.annual_leave_accounts
      in share row exclusive mode
    `);
    const [actor] = await transaction`
      select id from public.users
      where role = 'director' and is_active is true
      order by created_at, id
      limit 1
    `;
    if (!actor) throw new Error("An active director account is required.");

    const expected = await expectedMemberships(transaction, options);
    for (const { email, departmentCode } of options.moves) {
      const [department] = await transaction`
        select code from public.departments
        where code = ${departmentCode} and is_active is true
      `;
      if (!department)
        throw new Error(`Department is missing: ${departmentCode}`);
      const [beforeEmployee] = await transaction`
        select id, display_name, email, department_code, is_active, version
        from public.employees where lower(email) = lower(${email}) for update
      `;
      const [afterEmployee] = await transaction`
        update public.employees
        set department_code = ${departmentCode},
          version = version + 1,
          updated_by_user_id = ${actor.id}
        where id = ${beforeEmployee.id}
        returning id, display_name, email, department_code, is_active, version
      `;
      await transaction`
        delete from public.employee_department_memberships membership
        where membership.employee_id = ${beforeEmployee.id}
          and membership.department_code <> ${departmentCode}
      `;
      await transaction`
        insert into public.employee_roster_actions (
          id, employee_id, action, actor_user_id, before_snapshot, after_snapshot
        ) values (
          ${randomUUID()}, ${beforeEmployee.id}, 'update', ${actor.id},
          ${JSON.stringify(beforeEmployee)}, ${JSON.stringify(afterEmployee)}
        )
      `;
    }
    for (const { email, departmentCode } of options.addMemberships) {
      const [employee] = await transaction`
        select employee.id
        from public.employees employee
        join public.departments department on department.code = ${departmentCode}
        where lower(employee.email) = lower(${email})
          and employee.is_active is true
          and department.is_active is true
      `;
      if (!employee) {
        throw new Error(
          `Cannot add ${departmentCode} membership for ${email}.`,
        );
      }
      await transaction`
        insert into public.employee_department_memberships (
          employee_id, department_code
        ) values (${employee.id}, ${departmentCode})
        on conflict (employee_id, department_code) do nothing
      `;
    }
    for (const email of options.removals) {
      const [employee] = await transaction`
        select id from public.employees
        where lower(email) = lower(${email}) for update
      `;
      await transaction`
        delete from public.annual_leave_accounts
        where employee_id = ${employee.id}
      `;
      await transaction`delete from public.employees where id = ${employee.id}`;
    }
    for (const code of options.dropDepartments) {
      const [references] = await transaction`
        select
          (select count(*)::integer from public.employees
            where department_code = ${code}) as employees,
          (select count(*)::integer from public.employee_department_memberships
            where department_code = ${code}) as memberships,
          (select count(*)::integer from public.leave_requests
            where department_code = ${code}) as requests
      `;
      if (
        Number(references.employees) !== 0 ||
        Number(references.memberships) !== 0 ||
        Number(references.requests) !== 0
      ) {
        throw new Error(
          `Department ${code} still has references: ${JSON.stringify(references)}.`,
        );
      }
      await transaction`delete from public.departments where code = ${code}`;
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
    const result = await verifyResult(transaction, options, before, expected);
    return { backupPath, result };
  });
}

const options = parseArguments(process.argv.slice(2));
const sql = databaseClient();
try {
  const snapshot = await databaseSnapshot(sql, options);
  assertSafeRemoval(snapshot);
  const token = confirmationToken(snapshot);
  printPreview(snapshot, token);
  if (!options.apply) {
    console.log("Dry-run only. No database rows were changed.");
  } else {
    if (!options.confirm || options.confirm !== token) {
      throw new Error(`Apply requires --confirm ${token}`);
    }
    const { backupPath, result } = await applyReconciliation(
      sql,
      options,
      options.confirm,
    );
    console.log(`Backup written: ${backupPath}`);
    console.log(`Reconciliation committed: ${JSON.stringify(result)}`);
  }
} finally {
  await sql.end({ timeout: 5 });
}
