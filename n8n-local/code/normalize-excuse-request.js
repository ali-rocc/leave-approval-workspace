const sourceId = "sample-excuse-form";

function compact(value) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeRequestKind(value) {
  const normalized = compact(value).toLowerCase();
  if (normalized === "excuse") return "excuse";
  if (normalized.startsWith("excuse ")) {
    const suffix = normalized.slice("excuse".length).trim();
    if (/[\u0600-\u06ff]/u.test(suffix)) return "excuse";
  }
  return normalized;
}

function normalizeHeader(value) {
  return compact(value)
    .normalize("NFKC")
    .replace(/[\u2018\u2019]/g, "'")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9']+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function findValue(row, aliases) {
  const entries = Object.entries(row).map(([header, value]) => [
    normalizeHeader(header),
    value,
  ]);

  for (const alias of aliases) {
    const normalizedAlias = normalizeHeader(alias);
    for (const [normalizedHeader, value] of entries) {
      if (
        normalizedHeader === normalizedAlias ||
        normalizedHeader.startsWith(`${normalizedAlias} `)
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

  const result = `${year}-${month}-${day}`;
  const parsed = new Date(`${result}T00:00:00Z`);
  if (
    Number.isNaN(parsed.valueOf()) ||
    parsed.toISOString().slice(0, 10) !== result
  ) {
    throw new Error(`${fieldName} is not a valid calendar date.`);
  }

  return result;
}

function parseRiyadhTimestamp(value) {
  const raw = compact(value);
  const localMatch =
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(
      raw,
    );

  if (localMatch) {
    const [, month, day, year, rawHour, minute, rawSecond, meridiem] =
      localMatch;
    let hour = Number(rawHour);
    const second = rawSecond ?? "00";

    if (meridiem) {
      if (hour < 1 || hour > 12) {
        throw new Error("Timestamp is not a valid Riyadh date and time.");
      }
      if (hour === 12) hour = 0;
      if (meridiem.toLowerCase() === "pm") hour += 12;
    } else if (hour > 23) {
      throw new Error("Timestamp is not a valid Riyadh date and time.");
    }

    const iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}T${String(hour).padStart(2, "0")}:${minute}:${second}+03:00`;
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.valueOf())) {
      throw new Error("Timestamp is not a valid Riyadh date and time.");
    }
    return parsed.toISOString();
  }

  if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) {
    throw new Error("Timestamp is not a recognized date and time.");
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.valueOf())) {
    throw new Error("Timestamp is not a recognized date and time.");
  }
  return parsed.toISOString();
}

function parseTime(value, fieldName) {
  const raw = compact(value)
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/\s+/g, " ");
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/.exec(raw);
  if (!match) {
    throw new Error(
      `${fieldName} must use a recognized time such as 09:30 or 2:30 PM.`,
    );
  }

  const [, rawHour, minute, rawSecond, meridiem] = match;
  let hour = Number(rawHour);
  const second = Number(rawSecond ?? "0");
  if (Number(minute) > 59 || second > 59) {
    throw new Error(`${fieldName} is not a valid time.`);
  }
  if (second !== 0) {
    throw new Error(`${fieldName} must use whole minutes.`);
  }

  if (meridiem) {
    if (hour < 1 || hour > 12) {
      throw new Error(`${fieldName} is not a valid time.`);
    }
    if (hour === 12) hour = 0;
    if (meridiem === "pm") hour += 12;
  } else if (hour > 23) {
    throw new Error(`${fieldName} is not a valid time.`);
  }

  return `${String(hour).padStart(2, "0")}:${minute}`;
}

function timeToMinutes(value) {
  const [hour, minute] = value.split(":").map(Number);
  return hour * 60 + minute;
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
      for (const key of ["url", "href", "link", "value", "webViewLink"]) {
        if (key in current) pending.push(current[key]);
      }
      continue;
    }

    const raw = compact(current);
    if (!raw) continue;
    const links = raw.match(/https?:\/\/[^\s,;"'<>]+/g) || [];
    candidates.push(...(links.length ? links : [raw]));
  }

  return candidates;
}

function normalizeDocumentUrl(value) {
  for (const rawCandidate of documentLinkCandidates(value)) {
    const candidate = rawCandidate
      .replace(/^[\[(<{]+/g, "")
      .replace(/[\])>},.]+$/g, "");
    if (
      /^https:\/\/(?:drive\.google\.com|docs\.google\.com)(?=\/|[?#]|$)[^\s]*$/i.test(
        candidate,
      )
    ) {
      return candidate;
    }
  }
  throw new Error(
    "Supporting document must be a valid HTTPS Google Drive link.",
  );
}

function normalizeDuration(value) {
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

function inferDepartment(explicitDepartment, jobTitle) {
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
  if (explicit) {
    const departmentCode = departmentAliases[explicit];
    if (!departmentCode) {
      throw new Error(`Unsupported Department: ${explicitDepartment}.`);
    }
    return departmentCode;
  }

  const normalizedJobTitle = compact(jobTitle).toLowerCase();
  if (!normalizedJobTitle) return undefined;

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

  throw new Error(
    `Unable to resolve a department from Job title: ${jobTitle}. Add the job title mapping.`,
  );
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

function normalizeRow(row) {
  const submittedRequestKind = normalizeRequestKind(
    findValue(row, ["Type of Request"]),
  );
  if (submittedRequestKind && submittedRequestKind !== "excuse") {
    throw new Error(
      `This excuse normalizer received Type of Request: ${submittedRequestKind}.`,
    );
  }

  const timestamp = findValue(row, ["Timestamp"]);
  const employeeName = compact(
    findValue(row, ["Name", "Employee Name", "Employee's Name"]),
  );
  const employeeEmail = compact(
    findValue(row, ["Email Address", "Employee Email", "Employee's Email"]),
  ).toLowerCase();
  const jobTitle = compact(
    findValue(row, ["Job Title", "Job title مسمى الوظيفي"]),
  );
  const explicitDepartment = findValue(row, ["Department", "Departments"]);
  const reason = compact(
    findValue(row, ["Reason for Excuse Permission", "Excuse Reason", "Reason"]),
  );
  const rawDuration = findValue(row, [
    "Excuse hours",
    "Excuse Duration",
    "Duration",
  ]);
  const rawDate = findValue(row, ["Excuse Date", "Date"]);
  const rawTimeOut = findValue(row, ["Time Out", "Out Time"]);
  const rawTimeIn = findValue(row, ["Time In", "Return Time"]);
  const rawReplacement = findValue(row, [
    "Availability of a replacement employee",
    "Replacement Employee Available",
    "Replacement Availability",
  ]);
  const rawDocument = findValue(row, ["Document URL", "Upload your Documents"]);
  const supervisorEmail = compact(
    findValue(row, [
      "Direct Supervisor Email",
      "Direct Supervisor",
      "Supervisor Email",
    ]),
  ).toLowerCase();
  const rowNumber = compact(findValue(row, ["row_number", "Row Number"]));

  if (!employeeName) throw new Error("Name is required.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(employeeEmail)) {
    throw new Error("Email Address is invalid.");
  }
  if (supervisorEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supervisorEmail)) {
    throw new Error("Direct Supervisor Email must be a valid email address.");
  }
  if (!reason) throw new Error("Reason for Excuse Permission is required.");

  const excuseDate = parseDate(rawDate, "Excuse Date");
  const timeOut = parseTime(rawTimeOut, "Time Out");
  const timeIn = parseTime(rawTimeIn, "Time In");
  const duration = normalizeDuration(rawDuration);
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
  const departmentCode = inferDepartment(explicitDepartment, jobTitle);
  const submittedAt = parseRiyadhTimestamp(timestamp);
  const sourceIdentity =
    rowNumber ||
    [timestamp, employeeEmail, excuseDate, timeOut, timeIn].join("|");
  const externalHash = stableFingerprint(`${sourceId}|${sourceIdentity}`);

  return {
    externalRequestId: `google-forms-excuse:${externalHash}`,
    requestKind: "excuse",
    employeeName,
    employeeEmail,
    ...(supervisorEmail ? { supervisorEmail } : {}),
    ...(departmentCode ? { departmentCode } : {}),
    leaveType: duration.leaveType,
    leaveCategory: "Excuse",
    startDate: excuseDate,
    endDate: excuseDate,
    startTime: timeOut,
    endTime: timeIn,
    reason,
    notes: jobTitle ? `Job title: ${jobTitle}` : "",
    ...(compact(rawDocument)
      ? { documentUrl: normalizeDocumentUrl(rawDocument) }
      : {}),
    ...replacement,
    source: "google_forms_excuse",
    submittedAt,
  };
}

return $input.all().map((item, index) => ({
  json: {
    payload: normalizeRow(item.json),
  },
  pairedItem: { item: index },
}));
