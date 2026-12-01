const employeeDepartments = new Map();
const leaveSourceId = "sample-leave-form";
const excuseSourceId = "sample-excuse-form";

const employeesByDepartment = {
  doctors: [
    "Dr. Sample Alpha",
    "Dr. Sample Bravo",
    "Dr. Sample Charlie",
    "Dr. Sample Delta",
    "Dr. Sample Echo",
    "Dr. Sample Foxtrot",
    "Dr. Sample Golf",
    "Dr. Sample Hotel",
  ],
  nursing: [
    "Sample Dental Assistant Alpha",
    "Sample Dental Assistant Bravo",
    "Sample Dental Assistant Charlie",
    "Sample Dental Assistant Delta",
  ],
  radiology: ["Sample Radiology Alpha", "Sample Radiology Bravo"],
  sterilization: ["Sample Sterilization Alpha", "Sample Sterilization Bravo"],
  laboratory: ["Sample Laboratory Alpha", "Sample Laboratory Bravo"],
  reception: [
    "Sample Reception Alpha",
    "Sample Reception Bravo",
    "Sample Reception Charlie",
  ],
};

// Confirmed and commonly submitted English variants for the complete doctor
// roster. These are used only to infer the department; the submitted name is
// preserved unchanged for the application's authoritative roster resolver.
const doctorSubmittedNameVariants = [
  "Doctor Alpha",
  "Doctor Bravo",
  "Doctor Charlie",
  "Doctor Delta",
  "Doctor Echo",
  "Doctor Foxtrot",
  "Doctor Golf",
  "Doctor Hotel",
];

// Keep common first-name transliterations aligned with the application's
// roster resolver. The roster-wide uniqueness check below decides whether a
// submitted first name is safe to treat as a doctor; this table never assigns
// a name to a specific person by itself.
const doctorFirstNameGroups = [
  ["alpha", "alfa"],
  ["charlie", "charly"],
  ["echo", "eko"],
  ["foxtrot", "foxrot"],
];
const doctorFirstNameAliases = new Map();
for (const [canonical, ...aliases] of doctorFirstNameGroups) {
  doctorFirstNameAliases.set(canonical, canonical);
  for (const alias of aliases) doctorFirstNameAliases.set(alias, canonical);
}

for (const [departmentCode, employees] of Object.entries(
  employeesByDepartment,
)) {
  for (const employee of employees) {
    employeeDepartments.set(employee.toLowerCase(), departmentCode);
  }
}

function compact(value) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeLeaveCategory(value) {
  const category = compact(value);
  if (!category) return "";

  const normalized = category
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const categories = [
    ["sick_leave", "sick leave"],
    ["annual_leave", "annual leave"],
    ["emergency_leave", "emergency leave"],
    ["scientific_leave", "scientific leave"],
    ["maternity_leave", "maternity leave"],
    ["bereavement_leave", "bereavement leave"],
    ["unpaid_leave", "unpaid leave"],
    ["marriage_leave", "marriage leave"],
  ];

  for (const [code, englishName] of categories) {
    if (normalized === englishName) return code;
    if (normalized.startsWith(`${englishName} `)) {
      const suffix = normalized.slice(englishName.length).trim();
      if (/[\u0600-\u06ff]/u.test(suffix)) return code;
    }
  }

  // Preserve an unknown value so the API can reject it explicitly instead of
  // silently converting it to the wrong category.
  return category;
}

function documentLinkCandidates(value) {
  const pending = Array.isArray(value) ? [...value] : [value];
  const candidates = [];

  while (pending.length > 0) {
    const current = pending.shift();
    if (current === null || current === undefined) continue;
    if (Array.isArray(current)) {
      pending.push(...current);
      continue;
    }
    if (typeof current === "object") {
      for (const key of ["url", "href", "link", "value"]) {
        if (key in current) pending.push(current[key]);
      }
      continue;
    }

    const raw = compact(current);
    if (!raw) continue;
    const extractedUrls = raw.match(/https?:\/\/[^\s,;"'<>]+/gi) || [];
    candidates.push(...extractedUrls);
    if (extractedUrls.length === 0) candidates.push(raw);
  }

  return candidates;
}

function normalizeGoogleDriveDocumentUrl(value) {
  if (value === null || value === undefined || compact(value) === "") {
    return null;
  }

  for (const rawCandidate of documentLinkCandidates(value)) {
    const candidate = rawCandidate
      .replace(/^[\[(<{]+/, "")
      .replace(/[\])>},.]+$/, "");
    // n8n's task-runner sandbox does not guarantee that the global URL
    // constructor is available. Match an exact HTTPS Google host and require a
    // hostname boundary so lookalikes such as drive.google.com.evil.example
    // cannot pass validation.
    if (
      /^https:\/\/(?:drive\.google\.com|docs\.google\.com)(?=\/|[?#]|$)[^\s]*$/i.test(
        candidate,
      )
    ) {
      return candidate;
    }
  }

  throw new Error("Document URL must be a valid HTTPS Google Drive link.");
}

function doctorNameFingerprint(value) {
  const tokens = compact(value)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/^\s*(?:(?:dr|doctor)(?:[.\s:,-]+))/u, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .flatMap((originalToken, index) => {
      let token = originalToken;
      if (index > 0 && ["al", "el", "bin", "bint", "ibn"].includes(token)) {
        return [];
      }
      if (index > 0 && /^(?:al|el)[a-z]{3,}$/.test(token)) {
        token = token.slice(2);
      }
      return [doctorFirstNameAliases.get(token) || token];
    });

  return {
    compact: tokens.join(""),
    firstToken: tokens[0] || "",
    lastToken: tokens[tokens.length - 1] || "",
    tokenCount: tokens.length,
  };
}

function editDistance(left, right) {
  if (left === right) return 0;
  const rows = Array.from({ length: left.length + 1 }, () =>
    Array(right.length + 1).fill(0),
  );
  for (let row = 0; row <= left.length; row += 1) rows[row][0] = row;
  for (let column = 0; column <= right.length; column += 1) {
    rows[0][column] = column;
  }
  for (let row = 1; row <= left.length; row += 1) {
    for (let column = 1; column <= right.length; column += 1) {
      const substitutionCost = left[row - 1] === right[column - 1] ? 0 : 1;
      rows[row][column] = Math.min(
        rows[row - 1][column] + 1,
        rows[row][column - 1] + 1,
        rows[row - 1][column - 1] + substitutionCost,
      );
      if (
        row > 1 &&
        column > 1 &&
        left[row - 1] === right[column - 2] &&
        left[row - 2] === right[column - 1]
      ) {
        rows[row][column] = Math.min(
          rows[row][column],
          rows[row - 2][column - 2] + substitutionCost,
        );
      }
    }
  }
  return rows[left.length][right.length];
}

const canonicalDoctorFingerprints = employeesByDepartment.doctors.map(
  doctorNameFingerprint,
);
const knownDoctorFingerprints = new Set(
  [...employeesByDepartment.doctors, ...doctorSubmittedNameVariants]
    .map((name) => doctorNameFingerprint(name).compact)
    .filter(Boolean),
);

const doctorFirstNameOwners = new Map();
for (let index = 0; index < canonicalDoctorFingerprints.length; index += 1) {
  const fingerprints = [
    canonicalDoctorFingerprints[index],
    doctorNameFingerprint(doctorSubmittedNameVariants[index]),
  ];
  for (const fingerprint of fingerprints) {
    if (!fingerprint.firstToken) continue;
    const owners =
      doctorFirstNameOwners.get(fingerprint.firstToken) || new Set();
    owners.add(index);
    doctorFirstNameOwners.set(fingerprint.firstToken, owners);
  }
}

function hasDoctorTitle(value) {
  return /^\s*(?:dr|doctor)(?=$|[.\s:,-])/i.test(String(value ?? ""));
}

function isRosterDoctorName(value) {
  const input = doctorNameFingerprint(value);
  if (!input.compact) return false;
  if (knownDoctorFingerprints.has(input.compact)) return true;
  if (input.tokenCount === 1) {
    const owners = doctorFirstNameOwners.get(input.firstToken);
    return hasDoctorTitle(value) && owners?.size === 1;
  }
  if (input.tokenCount < 2 || input.compact.length < 7) return false;

  return canonicalDoctorFingerprints.some((candidate) => {
    const distance = editDistance(input.compact, candidate.compact);
    const maximumDistance = input.compact.length <= 8 ? 1 : 2;
    return (
      editDistance(input.firstToken, candidate.firstToken) <= 1 &&
      editDistance(input.lastToken, candidate.lastToken) <= 2 &&
      distance <= maximumDistance &&
      distance / Math.max(input.compact.length, candidate.compact.length) <=
        0.15
    );
  });
}

// A deterministic 128-bit fingerprint for idempotency. This intentionally uses
// only JavaScript supported directly by the n8n Code sandbox.
function stableFingerprint(value) {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;

  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    h1 = h2 ^ Math.imul(h1 ^ code, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ code, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ code, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ code, 2716044179);
  }

  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);

  return [h1, h2, h3, h4]
    .map((part) => (part >>> 0).toString(16).padStart(8, "0"))
    .join("");
}

function findValue(row, aliases) {
  for (const [rawKey, value] of Object.entries(row)) {
    const key = compact(rawKey).toLowerCase();

    for (const alias of aliases) {
      const normalizedAlias = alias.toLowerCase();
      if (
        key === normalizedAlias ||
        key.startsWith(`${normalizedAlias} `) ||
        key.includes(`(${normalizedAlias})`)
      ) {
        return value;
      }
    }
  }

  return undefined;
}

function parseDate(value, fieldName) {
  const raw = compact(value);
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const usMatch = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw);

  let year;
  let month;
  let day;

  if (isoMatch) {
    [, year, month, day] = isoMatch;
  } else if (usMatch) {
    [, month, day, year] = usMatch;
    month = month.padStart(2, "0");
    day = day.padStart(2, "0");
  } else {
    throw new Error(`${fieldName} must use M/D/YYYY or YYYY-MM-DD.`);
  }

  const numericYear = Number(year);
  const numericMonth = Number(month);
  const numericDay = Number(day);
  const leapYear =
    numericYear % 4 === 0 &&
    (numericYear % 100 !== 0 || numericYear % 400 === 0);
  const daysInMonth = [
    31,
    leapYear ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];
  if (
    !Number.isInteger(numericYear) ||
    !Number.isInteger(numericMonth) ||
    !Number.isInteger(numericDay) ||
    numericMonth < 1 ||
    numericMonth > 12 ||
    numericDay < 1 ||
    numericDay > daysInMonth[numericMonth - 1]
  ) {
    throw new Error(`${fieldName} is not a valid calendar date.`);
  }

  return {
    iso: `${String(numericYear).padStart(4, "0")}-${String(numericMonth).padStart(2, "0")}-${String(numericDay).padStart(2, "0")}`,
    sortKey: numericYear * 10_000 + numericMonth * 100 + numericDay,
  };
}

function parseRiyadhTimestamp(value) {
  const raw = compact(value);
  const match =
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})$/.exec(raw);

  if (!match) {
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.valueOf())) {
      throw new Error("Timestamp is not a recognized date and time.");
    }
    return parsed.toISOString();
  }

  const [, month, day, year, hour, minute, second] = match;
  const iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}T${hour.padStart(2, "0")}:${minute}:${second}+03:00`;
  const parsed = new Date(iso);

  if (Number.isNaN(parsed.valueOf())) {
    throw new Error("Timestamp is not a valid Riyadh date and time.");
  }

  return parsed.toISOString();
}

function normalizeRequestType(value, hasDateRange) {
  const normalized = compact(value)
    .toLowerCase()
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\s+/g, " ");

  const requestTypes = new Map([
    ["full day", "full_day"],
    ["one-hour permission - start of shift", "one_hour_start_of_shift"],
    ["one hour permission - start of shift", "one_hour_start_of_shift"],
    ["one-hour permission - end of shift", "one_hour_end_of_shift"],
    ["one hour permission - end of shift", "one_hour_end_of_shift"],
    ["two-hour permission - start of shift", "two_hour_start_of_shift"],
    ["two hour permission - start of shift", "two_hour_start_of_shift"],
    ["two-hour permission - end of shift", "two_hour_end_of_shift"],
    ["two hour permission - end of shift", "two_hour_end_of_shift"],
  ]);

  if (!normalized && hasDateRange) {
    return "full_day";
  }

  const requestType = requestTypes.get(normalized);
  if (!requestType) {
    throw new Error(`Unsupported Request Type: ${value || "blank"}.`);
  }

  return requestType;
}

function inferDepartment(explicitDepartment, employeeName, jobTitle) {
  const departmentAliases = {
    doctor: "doctors",
    doctors: "doctors",
    laboratory: "laboratory",
    lab: "laboratory",
    nursing: "nursing",
    nurse: "nursing",
    radiology: "radiology",
    reception: "reception",
    receptionist: "reception",
    sterilization: "sterilization",
    accounting: "accounting",
    accountant: "accounting",
    inventory: "inventory",
    administrator: "reception",
  };
  const explicit = compact(explicitDepartment).toLowerCase();
  if (explicit && departmentAliases[explicit]) {
    return departmentAliases[explicit];
  }

  const normalizedJobTitle = compact(jobTitle).toLowerCase();
  const jobTitleRules = [
    [/dental lab|laboratory|lab technician/, "laboratory"],
    [/dentist|doctor/, "doctors"],
    [/dental assistant|nurs/, "nursing"],
    [/radiology|x-?ray/, "radiology"],
    [/sterili[sz]ation/, "sterilization"],
    [/reception|receptionist|administrator/, "reception"],
    [/accountant|accounting/, "accounting"],
    [/inventory/, "inventory"],
  ];

  for (const [pattern, departmentCode] of jobTitleRules) {
    if (pattern.test(normalizedJobTitle)) {
      return departmentCode;
    }
  }

  const employeeDepartment = employeeDepartments.get(
    compact(employeeName).toLowerCase(),
  );
  if (employeeDepartment) {
    return employeeDepartment;
  }
  if (isRosterDoctorName(employeeName)) return "doctors";

  throw new Error(
    `Unable to resolve a department for ${employeeName}. Add the employee or job title mapping.`,
  );
}

function normalizeLeaveRow(row) {
  const timestamp = findValue(row, ["Timestamp"]);
  const employeeName = compact(
    findValue(row, ["Employee Name", "Employee's Name"]),
  );
  const employeeEmail = compact(
    findValue(row, ["Employee Email", "Employee's Email"]),
  ).toLowerCase();
  const jobTitle = compact(findValue(row, ["Job Title"]));
  const supervisorEmail = compact(
    findValue(row, ["Direct Supervisor", "Supervisor Email"]),
  ).toLowerCase();
  const leaveCategory = normalizeLeaveCategory(
    findValue(row, ["Leave Category", "Leave Type"]),
  );
  const reason = compact(findValue(row, ["Reason", "Reason to Leave"]));
  const rawStartDate = findValue(row, ["Leave Start Date", "Start Date"]);
  const rawEndDate = findValue(row, ["Leave End Date", "End Date"]);
  const rawRequestType = findValue(row, ["Request Type", "Status"]);
  const startTime = compact(findValue(row, ["Start Time"])) || null;
  const endTime = compact(findValue(row, ["End Time"])) || null;
  const documentUrl = normalizeGoogleDriveDocumentUrl(
    findValue(row, ["Document URL", "Upload your Documents"]),
  );
  const explicitDepartment = findValue(row, ["Department", "Departments"]);
  const rowNumber = compact(findValue(row, ["row_number", "Row Number"]));

  if (!employeeName) throw new Error("Employee Name is required.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(employeeEmail)) {
    throw new Error("Employee Email is invalid.");
  }
  if (supervisorEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supervisorEmail)) {
    throw new Error("Direct Supervisor must contain a valid email address.");
  }
  if (!reason) throw new Error("Reason is required.");

  const parsedStartDate = parseDate(rawStartDate, "Leave Start Date");
  const parsedEndDate = parseDate(rawEndDate, "Leave End Date");
  if (parsedEndDate.sortKey < parsedStartDate.sortKey)
    throw new Error("Leave End Date must not be before Leave Start Date.");
  const startDate = parsedStartDate.iso;
  const endDate = parsedEndDate.iso;

  const leaveType = normalizeRequestType(
    rawRequestType,
    Boolean(rawStartDate && rawEndDate),
  );
  if (leaveType !== "full_day" && (!startTime || !endTime)) {
    throw new Error(
      "Timed permissions require Start Time and End Time until shift rules are configured.",
    );
  }

  const departmentCode = inferDepartment(
    explicitDepartment,
    employeeName,
    jobTitle,
  );
  const submittedAt = parseRiyadhTimestamp(timestamp);
  const sourceIdentity =
    rowNumber || [timestamp, employeeEmail, startDate, endDate].join("|");
  const externalHash = stableFingerprint(`${leaveSourceId}|${sourceIdentity}`);
  const notes = [
    jobTitle ? `Job title: ${jobTitle}` : "",
    supervisorEmail ? "Supervisor response present: yes" : "",
    documentUrl ? "Supporting document present: yes" : "",
  ]
    .filter(Boolean)
    .join("; ");

  return {
    externalRequestId: `google-forms:${externalHash}`,
    employeeName,
    employeeEmail,
    ...(supervisorEmail ? { supervisorEmail } : {}),
    departmentCode,
    leaveType,
    ...(leaveCategory ? { leaveCategory } : {}),
    startDate,
    endDate,
    startTime,
    endTime,
    reason,
    notes,
    ...(documentUrl ? { documentUrl } : {}),
    source: "google_forms",
    submittedAt,
  };
}

function parseExcuseTime(value, fieldName) {
  const raw = compact(value);
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(raw);
  if (!match) {
    throw new Error(
      `${fieldName} must use a recognizable time such as 2:00 PM or 14:00.`,
    );
  }

  let hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] || "0");
  const period = (match[4] || "").toLowerCase();

  if (minute > 59 || second > 59) {
    throw new Error(`${fieldName} is not a valid time.`);
  }

  if (period) {
    if (hour < 1 || hour > 12)
      throw new Error(`${fieldName} is not a valid time.`);
    if (period === "am" && hour === 12) hour = 0;
    if (period === "pm" && hour !== 12) hour += 12;
  } else if (hour > 23) {
    throw new Error(`${fieldName} is not a valid time.`);
  }

  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function timeToMinutes(value) {
  const [hour, minute] = value.split(":").map(Number);
  return hour * 60 + minute;
}

function normalizeExcuseDuration(value) {
  const normalized = compact(value)
    .toLowerCase()
    .replace(/[\u2013\u2014-]/g, " ")
    .replace(/&/g, " and ")
    .replace(/\s+/g, " ")
    .trim();

  const durations = new Map([
    ["30 minute", ["excuse_30_minutes", 30]],
    ["30 minutes", ["excuse_30_minutes", 30]],
    ["30 min", ["excuse_30_minutes", 30]],
    ["30 mins", ["excuse_30_minutes", 30]],
    ["half hour", ["excuse_30_minutes", 30]],
    ["half an hour", ["excuse_30_minutes", 30]],
    ["0.5 hour", ["excuse_30_minutes", 30]],
    ["1 hour", ["excuse_60_minutes", 60]],
    ["one hour", ["excuse_60_minutes", 60]],
    ["60 minute", ["excuse_60_minutes", 60]],
    ["60 minutes", ["excuse_60_minutes", 60]],
    ["1 hour and 30 minutes", ["excuse_90_minutes", 90]],
    ["1 hour 30 minutes", ["excuse_90_minutes", 90]],
    ["one hour and 30 minutes", ["excuse_90_minutes", 90]],
    ["one and a half hours", ["excuse_90_minutes", 90]],
    ["1.5 hours", ["excuse_90_minutes", 90]],
    ["90 minute", ["excuse_90_minutes", 90]],
    ["90 minutes", ["excuse_90_minutes", 90]],
    ["2 hour", ["excuse_120_minutes", 120]],
    ["2 hours", ["excuse_120_minutes", 120]],
    ["two hours", ["excuse_120_minutes", 120]],
    ["120 minute", ["excuse_120_minutes", 120]],
    ["120 minutes", ["excuse_120_minutes", 120]],
  ]);

  const duration = durations.get(normalized);
  if (!duration) {
    throw new Error(`Unsupported Excuse hours: ${value || "blank"}.`);
  }

  return { leaveType: duration[0], minutes: duration[1] };
}

function normalizeReplacement(value) {
  const raw = compact(value);
  const normalized = raw.toLowerCase();
  if (["yes", "y", "available"].includes(normalized)) {
    return { replacementAvailability: "yes" };
  }
  if (["no", "n", "not available"].includes(normalized)) {
    return { replacementAvailability: "no" };
  }
  if (!raw) {
    throw new Error("Availability of a replacement employee is required.");
  }
  if (normalized === "other") {
    throw new Error(
      "Replacement availability set to Other must include the entered detail.",
    );
  }

  const detail = raw.replace(/^other\s*:\s*/i, "").trim();
  if (!detail) {
    throw new Error(
      "Replacement availability set to Other must include the entered detail.",
    );
  }

  return {
    replacementAvailability: "other",
    replacementDetails: detail,
  };
}

function normalizeExcuseRow(row) {
  const timestamp = findValue(row, ["Timestamp"]);
  const employeeName = compact(
    findValue(row, ["Name", "Employee Name", "Employee's Name"]),
  );
  const employeeEmail = compact(
    findValue(row, ["Email Address", "Employee Email", "Employee's Email"]),
  ).toLowerCase();
  const jobTitle = compact(findValue(row, ["Job Title", "Job title"]));
  const explicitDepartment = findValue(row, ["Department", "Departments"]);
  const reason = compact(
    findValue(row, ["Reason for Excuse Permission", "Excuse Reason"]),
  );
  const rawDuration = findValue(row, [
    "Excuse hours",
    "Excuse Duration",
    "Duration",
  ]);
  const rawDate = findValue(row, ["Excuse Date"]);
  const rawTimeOut = findValue(row, ["Time Out", "Out Time"]);
  const rawTimeIn = findValue(row, ["Time In", "Return Time"]);
  const rawReplacement = findValue(row, [
    "Availability of a replacement employee",
    "Replacement Employee Available",
    "Replacement Availability",
  ]);
  const supervisorEmail = compact(
    findValue(row, [
      "Direct Supervisor Email",
      "Direct Supervisor",
      "Supervisor Email",
    ]),
  ).toLowerCase();
  const rowNumber = compact(findValue(row, ["row_number", "Row Number"]));

  if (!employeeName) throw new Error("Employee Name is required.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(employeeEmail)) {
    throw new Error("Employee Email is invalid.");
  }
  if (supervisorEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supervisorEmail)) {
    throw new Error("Direct Supervisor Email must be a valid email address.");
  }
  if (!reason) throw new Error("Reason for Excuse Permission is required.");

  const excuseDate = parseDate(rawDate, "Excuse Date").iso;
  const timeOut = parseExcuseTime(rawTimeOut, "Time Out");
  const timeIn = parseExcuseTime(rawTimeIn, "Time In");
  const duration = normalizeExcuseDuration(rawDuration);
  const actualMinutes = timeToMinutes(timeIn) - timeToMinutes(timeOut);
  if (actualMinutes <= 0) {
    throw new Error("Time In must be after Time Out on the same day.");
  }
  if (actualMinutes !== duration.minutes) {
    throw new Error(
      `Excuse hours says ${duration.minutes} minutes, but Time Out and Time In span ${actualMinutes} minutes.`,
    );
  }

  const replacement = normalizeReplacement(rawReplacement);
  const departmentCode = inferDepartment(
    explicitDepartment,
    employeeName,
    jobTitle,
  );
  const submittedAt = parseRiyadhTimestamp(timestamp);
  const sourceIdentity =
    rowNumber ||
    [timestamp, employeeEmail, excuseDate, timeOut, timeIn].join("|");
  const externalHash = stableFingerprint(`${excuseSourceId}|${sourceIdentity}`);

  return {
    externalRequestId: `google-forms-excuse:${externalHash}`,
    requestKind: "excuse",
    employeeName,
    employeeEmail,
    ...(supervisorEmail ? { supervisorEmail } : {}),
    departmentCode,
    leaveType: duration.leaveType,
    leaveCategory: "Excuse",
    startDate: excuseDate,
    endDate: excuseDate,
    startTime: timeOut,
    endTime: timeIn,
    reason,
    notes: jobTitle ? `Job title: ${jobTitle}` : "",
    ...replacement,
    source: "google_forms_excuse",
    submittedAt,
  };
}

function normalizeRequestKind(value) {
  const normalized = compact(value).toLowerCase();
  for (const requestKind of ["leave", "excuse"]) {
    if (normalized === requestKind) return requestKind;
    if (normalized.startsWith(`${requestKind} `)) {
      const suffix = normalized.slice(requestKind.length).trim();
      if (/[\u0600-\u06ff]/u.test(suffix)) return requestKind;
    }
  }
  throw new Error(
    `Type of Request must be Leave or Excuse; received: ${value || "blank"}.`,
  );
}

function normalizeUnifiedRow(row) {
  const requestKind = normalizeRequestKind(findValue(row, ["Type of Request"]));
  const payload =
    requestKind === "leave" ? normalizeLeaveRow(row) : normalizeExcuseRow(row);
  return { requestKind, payload };
}

return $input.all().map((item, index) => {
  try {
    return {
      json: normalizeUnifiedRow(item.json),
      pairedItem: { item: index },
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Input item ${index + 1}: ${message}`);
  }
});
