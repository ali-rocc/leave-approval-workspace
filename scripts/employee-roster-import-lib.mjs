import { createHash } from "node:crypto";
import { domainToASCII } from "node:url";

export const DEPARTMENT_DEFINITIONS = [
  {
    code: "doctors",
    color: "#4f46e5",
    maxAwayPerDay: 2,
    name: "Doctors",
    warningAt: 1,
  },
  {
    code: "nursing",
    color: "#059669",
    maxAwayPerDay: 3,
    name: "Dental Assistants",
    warningAt: 2,
  },
  {
    code: "radiology",
    color: "#7c3aed",
    maxAwayPerDay: 1,
    name: "Radiology",
    warningAt: 1,
  },
  {
    code: "sterilization",
    color: "#d97706",
    maxAwayPerDay: 1,
    name: "Sterilization",
    warningAt: 1,
  },
  {
    code: "laboratory",
    color: "#0891b2",
    maxAwayPerDay: 1,
    name: "Dental Laboratory",
    warningAt: 1,
  },
  {
    code: "reception",
    color: "#db2777",
    maxAwayPerDay: 2,
    name: "Reception",
    warningAt: 1,
  },
  {
    code: "accounting",
    color: "#0f766e",
    maxAwayPerDay: 1,
    name: "Accounting",
    warningAt: 1,
  },
  {
    code: "inventory",
    color: "#b45309",
    maxAwayPerDay: 1,
    name: "Inventory",
    warningAt: 1,
  },
];

const jobClassifications = new Map([
  ["assistant", { departmentCode: "nursing", specialty: null }],
  ["radiology", { departmentCode: "radiology", specialty: null }],
  ["sterillisation", { departmentCode: "sterilization", specialty: null }],
  ["sterilisation", { departmentCode: "sterilization", specialty: null }],
  ["sterilization", { departmentCode: "sterilization", specialty: null }],
  ["dental lab", { departmentCode: "laboratory", specialty: null }],
  ["reception/call center", { departmentCode: "reception", specialty: null }],
  ["manager", { excludeFromRoster: true }],
  ["director", { excludeFromRoster: true }],
  ["accountant", { departmentCode: "accounting", specialty: null }],
  ["inventory", { departmentCode: "inventory", specialty: null }],
  ["it", { excludeFromRoster: true }],
  [
    "general dentist",
    { departmentCode: "doctors", specialty: "General Dentistry" },
  ],
  ["oral surgery", { departmentCode: "doctors", specialty: "Oral Surgery" }],
  ["orthodontics", { departmentCode: "doctors", specialty: "Orthodontics" }],
  [
    "prosthodontics",
    { departmentCode: "doctors", specialty: "Prosthodontics" },
  ],
  [
    "pediatric dentistry",
    { departmentCode: "doctors", specialty: "Pediatric Dentistry" },
  ],
  ["endodontics", { departmentCode: "doctors", specialty: "Endodontics" }],
]);

function compact(value) {
  return String(value ?? "")
    .replace(/\s+/gu, " ")
    .trim();
}

function nameCaseWhenAllCaps(value) {
  const letters = value.replace(/[^\p{L}]+/gu, "");
  if (!letters || letters !== letters.toUpperCase()) return value;
  return value
    .toLocaleLowerCase("en")
    .replace(
      /(^|[\s-])([a-z])/gu,
      (_, prefix, letter) => `${prefix}${letter.toUpperCase()}`,
    );
}

function normalizeEmail(value, rowNumber) {
  const raw = compact(value).normalize("NFKC");
  const at = raw.lastIndexOf("@");
  const local = raw.slice(0, at).toLowerCase();
  const domain = domainToASCII(raw.slice(at + 1).replace(/\.$/u, ""));
  const email = `${local}@${domain.toLowerCase()}`;
  if (
    at < 1 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email) ||
    email.length > 254
  ) {
    throw new Error(`Workbook row ${rowNumber} has an invalid email address.`);
  }
  return email;
}

export function normalizeEmployeeAlias(value) {
  return compact(value)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
}

export function normalizeDoctorName(value) {
  return compact(value)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/^\s*(?:(?:dr|doctor)(?:[.\s:,-]+))/u, "")
    .replace(/[^a-z0-9]+/gu, " ")
    .trim()
    .replace(/\s+/gu, " ");
}

function doctorCodeBase(value) {
  const normalized = normalizeDoctorName(value).replace(/\s+/gu, "_");
  return (normalized || "doctor").slice(0, 64).replace(/_+$/u, "");
}

function uniqueDoctorCodes(employees) {
  const used = new Set();
  for (const employee of employees) {
    if (employee.departmentCode !== "doctors") continue;
    const base = doctorCodeBase(employee.displayName);
    let code = base;
    let suffix = 2;
    while (used.has(code)) {
      const suffixText = `_${suffix}`;
      code = `${base.slice(0, 64 - suffixText.length)}${suffixText}`;
      suffix += 1;
    }
    used.add(code);
    employee.doctorCode = code;
  }
}

function buildAliases(employees) {
  const doctorFirstNames = new Map();
  for (const employee of employees) {
    if (employee.departmentCode !== "doctors") continue;
    const firstName = normalizeDoctorName(employee.displayName).split(" ")[0];
    if (!firstName) continue;
    doctorFirstNames.set(firstName, (doctorFirstNames.get(firstName) ?? 0) + 1);
  }

  for (const employee of employees) {
    const rawAliases = [
      employee.sourceLatinName,
      employee.displayName,
      employee.arabicName,
    ];
    if (employee.departmentCode === "doctors") {
      rawAliases.push(`Doctor ${employee.sourceLatinName}`);
    }
    const aliases = new Map();
    for (const alias of rawAliases) {
      const normalized = normalizeEmployeeAlias(alias);
      if (alias && normalized && !aliases.has(normalized)) {
        aliases.set(normalized, compact(alias));
      }
    }
    employee.aliases = [...aliases].map(([normalizedAlias, alias]) => ({
      alias,
      normalizedAlias,
    }));

    if (employee.departmentCode !== "doctors") continue;
    const normalizedFullName = normalizeDoctorName(employee.displayName);
    const doctorAliases = new Set([normalizedFullName]);
    const firstName = normalizedFullName.split(" ")[0];
    if (firstName && doctorFirstNames.get(firstName) === 1) {
      doctorAliases.add(firstName);
    }
    employee.doctorAliases = [...doctorAliases].filter(Boolean);
  }
}

function classifyJob(rawJobTitle, options, rowNumber) {
  const normalizedJobTitle = compact(rawJobTitle).toLowerCase();
  if (!normalizedJobTitle) {
    if (options.blankJobDepartment !== "doctors") {
      throw new Error(
        `Workbook row ${rowNumber} has no job title. Pass --blank-job-department doctors only after verifying the source row.`,
      );
    }
    return {
      departmentCode: "doctors",
      specialty: "Unspecified (source workbook was blank)",
    };
  }
  const classification = jobClassifications.get(normalizedJobTitle);
  if (!classification) {
    throw new Error(
      `Workbook row ${rowNumber} has an unsupported job title: ${rawJobTitle}`,
    );
  }
  return classification;
}

function secondaryDepartments(options) {
  const configured = options.secondaryDepartments;
  if (!configured) return new Map();
  const entries =
    configured instanceof Map
      ? configured.entries()
      : Object.entries(configured);
  const result = new Map();
  const knownDepartments = new Set(
    DEPARTMENT_DEFINITIONS.map((department) => department.code),
  );

  for (const [rawEmail, rawDepartmentCodes] of entries) {
    const email = compact(rawEmail).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) {
      throw new Error(
        `Secondary-department option has an invalid email: ${rawEmail}`,
      );
    }
    const departmentCodes = Array.isArray(rawDepartmentCodes)
      ? rawDepartmentCodes
      : [rawDepartmentCodes];
    const normalizedCodes = new Set();
    for (const rawDepartmentCode of departmentCodes) {
      const departmentCode = compact(rawDepartmentCode).toLowerCase();
      if (!knownDepartments.has(departmentCode)) {
        throw new Error(
          `Secondary-department option for ${email} has an unsupported department: ${rawDepartmentCode}`,
        );
      }
      normalizedCodes.add(departmentCode);
    }
    result.set(email, [...normalizedCodes]);
  }
  return result;
}

function findRosterSheet(workbookResult) {
  const sheets = Array.isArray(workbookResult)
    ? workbookResult
    : [workbookResult];
  const sheet = sheets.find((candidate) => {
    const header = candidate?.rows?.[0] ?? [];
    return (
      compact(header[0]).includes("الاسم اللاتيني") &&
      compact(header[1]).includes("البريد الإلكتروني")
    );
  });
  if (!sheet) {
    throw new Error(
      "No worksheet has the expected Latin name and employee email columns.",
    );
  }
  return sheet;
}

function emailWarnings(employees) {
  const hints = new Map([
    ["gmail.co", "resembles gmail.com"],
    ["windoslive.com", "resembles windowslive.com"],
  ]);
  return employees.flatMap((employee) => {
    const domain = employee.email.split("@")[1];
    const hint = hints.get(domain);
    return hint
      ? [`Workbook row ${employee.sourceRow}: email domain ${domain} ${hint}.`]
      : [];
  });
}

export function parseEmployeeWorkbook(workbookResult, options = {}) {
  const sheet = findRosterSheet(workbookResult);
  const employees = [];
  const excludedRows = [];
  const secondaryByEmail = secondaryDepartments(options);
  for (let index = 1; index < sheet.rows.length; index += 1) {
    const row = sheet.rows[index] ?? [];
    if (row.every((value) => compact(value) === "")) continue;
    const sourceRow = index + 1;
    const sourceLatinName = compact(row[0]);
    const arabicName = compact(row[2]);
    const rawJobTitle = compact(row[3]);
    if (!sourceLatinName) {
      throw new Error(`Workbook row ${sourceRow} has no Latin employee name.`);
    }
    const classification = classifyJob(rawJobTitle, options, sourceRow);
    if (classification.excludeFromRoster) {
      excludedRows.push({
        rawJobTitle,
        sourceLatinName,
        sourceRow,
      });
      continue;
    }
    const baseDisplayName = nameCaseWhenAllCaps(sourceLatinName);
    const email = normalizeEmail(row[1], sourceRow);
    const departmentCodes = [
      classification.departmentCode,
      ...(secondaryByEmail.get(email) ?? []),
    ].filter(
      (departmentCode, position, values) =>
        values.indexOf(departmentCode) === position,
    );
    employees.push({
      aliases: [],
      arabicName,
      departmentCode: classification.departmentCode,
      departmentCodes,
      displayName:
        classification.departmentCode === "doctors"
          ? `Dr. ${baseDisplayName}`
          : baseDisplayName,
      doctorAliases: [],
      doctorCode: null,
      email,
      rawJobTitle,
      sourceLatinName,
      sourceRow,
      specialty: classification.specialty,
    });
  }

  if (employees.length === 0) throw new Error("The workbook has no employees.");
  const emails = new Set();
  const departmentNames = new Set();
  for (const employee of employees) {
    if (emails.has(employee.email)) {
      throw new Error(`Duplicate employee email: ${employee.email}`);
    }
    emails.add(employee.email);
    const nameKey = `${employee.departmentCode}:${employee.displayName.toLowerCase()}`;
    if (departmentNames.has(nameKey)) {
      throw new Error(
        `Duplicate employee name in ${employee.departmentCode}: ${employee.displayName}`,
      );
    }
    departmentNames.add(nameKey);
  }

  for (const email of secondaryByEmail.keys()) {
    if (!emails.has(email)) {
      throw new Error(
        `Secondary-department employee is not in the imported roster: ${email}`,
      );
    }
  }

  uniqueDoctorCodes(employees);
  buildAliases(employees);
  const counts = Object.fromEntries(
    DEPARTMENT_DEFINITIONS.map(({ code }) => [
      code,
      employees.filter((employee) => employee.departmentCodes.includes(code))
        .length,
    ]),
  );
  const membershipCount = employees.reduce(
    (total, employee) => total + employee.departmentCodes.length,
    0,
  );
  const digest = createHash("sha256")
    .update(JSON.stringify(employees), "utf8")
    .digest("hex");
  return {
    counts,
    digest,
    employees,
    excludedRows,
    membershipCount,
    warnings: emailWarnings(employees),
  };
}
