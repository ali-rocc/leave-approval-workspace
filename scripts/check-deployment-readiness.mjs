import postgres from "postgres";

const checks = [];

function record(kind, label, detail) {
  checks.push({ kind, label, detail });
}

function pass(label, detail) {
  record("pass", label, detail);
}

function warn(label, detail) {
  record("warn", label, detail);
}

function fail(label, detail) {
  record("fail", label, detail);
}

function isPrivateIpv4(hostname) {
  const octets = hostname.split(".").map(Number);
  if (
    octets.length !== 4 ||
    octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)
  ) {
    return false;
  }
  return (
    octets[0] === 10 ||
    (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
    (octets[0] === 192 && octets[1] === 168) ||
    octets[0] === 127
  );
}

function isLocalOrReservedHost(hostname) {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    normalized === "localhost" ||
    normalized === "::1" ||
    normalized.endsWith(".local") ||
    normalized.endsWith(".test") ||
    normalized.endsWith(".example") ||
    normalized.endsWith(".invalid") ||
    ["example.com", "example.net", "example.org"].some(
      (domain) => normalized === domain || normalized.endsWith(`.${domain}`),
    ) ||
    isPrivateIpv4(normalized)
  );
}

function parseUrl(name, value) {
  if (!value?.trim()) {
    fail(name, "is missing");
    return null;
  }
  try {
    return new URL(value.trim());
  } catch {
    fail(name, "is not a valid URL");
    return null;
  }
}

function validateSecret(name, value) {
  const normalized = value?.trim() ?? "";
  if (normalized.length < 32) {
    fail(name, "must contain at least 32 characters");
    return null;
  }
  if (/replace|your[-_ ]?secret|example|placeholder/i.test(normalized)) {
    fail(name, "still looks like a placeholder");
    return null;
  }
  pass(name, "is present and has an acceptable length");
  return normalized;
}

function validateTimeZone(value) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: value }).format();
    pass("APP_TIME_ZONE", "is a valid IANA timezone");
  } catch {
    fail("APP_TIME_ZONE", "is not a valid IANA timezone");
  }
}

const appUrl = parseUrl("APP_BASE_URL", process.env.APP_BASE_URL);
if (appUrl) {
  const isOriginOnly =
    !appUrl.username &&
    !appUrl.password &&
    appUrl.pathname === "/" &&
    !appUrl.search &&
    !appUrl.hash;
  if (
    appUrl.protocol !== "https:" ||
    !isOriginOnly ||
    isLocalOrReservedHost(appUrl.hostname)
  ) {
    fail(
      "APP_BASE_URL",
      "must be the final public HTTPS origin with no path, credentials, query, or fragment",
    );
  } else {
    pass("APP_BASE_URL", "is a canonical public HTTPS origin");
  }
}

const webhookUrl = parseUrl(
  "N8N_NOTIFICATION_WEBHOOK_URL",
  process.env.N8N_NOTIFICATION_WEBHOOK_URL,
);
if (webhookUrl) {
  if (
    webhookUrl.protocol !== "https:" ||
    webhookUrl.username ||
    webhookUrl.password ||
    isLocalOrReservedHost(webhookUrl.hostname) ||
    !webhookUrl.pathname.startsWith("/webhook/") ||
    webhookUrl.pathname.startsWith("/webhook-test/")
  ) {
    fail(
      "N8N_NOTIFICATION_WEBHOOK_URL",
      "must be an active public HTTPS production /webhook/ URL",
    );
  } else {
    pass("N8N_NOTIFICATION_WEBHOOK_URL", "is a public production webhook URL");
  }
}

const ingestionSecret = validateSecret(
  "N8N_INGESTION_SECRET",
  process.env.N8N_INGESTION_SECRET,
);
const notificationSecret = validateSecret(
  "N8N_NOTIFICATION_SECRET",
  process.env.N8N_NOTIFICATION_SECRET,
);
if (
  ingestionSecret &&
  notificationSecret &&
  ingestionSecret === notificationSecret
) {
  fail("Integration secret separation", "the two n8n secrets must differ");
} else if (ingestionSecret && notificationSecret) {
  pass("Integration secret separation", "uses independent credentials");
}

validateTimeZone(process.env.APP_TIME_ZONE ?? "");

let databaseUrl = null;
const parsedDatabaseUrl = parseUrl(
  "SUPABASE_DATABASE_URL",
  process.env.SUPABASE_DATABASE_URL,
);
if (parsedDatabaseUrl) {
  let password = "";
  try {
    password = decodeURIComponent(parsedDatabaseUrl.password);
  } catch {
    fail("SUPABASE_DATABASE_URL", "contains invalid percent encoding");
  }
  const valid =
    ["postgres:", "postgresql:"].includes(parsedDatabaseUrl.protocol) &&
    parsedDatabaseUrl.hostname.endsWith(".pooler.supabase.com") &&
    parsedDatabaseUrl.port === "6543" &&
    parsedDatabaseUrl.pathname === "/postgres" &&
    Boolean(parsedDatabaseUrl.username) &&
    Boolean(password) &&
    !/your-password|replace|placeholder/i.test(password);
  if (!valid) {
    fail(
      "SUPABASE_DATABASE_URL",
      "must be the populated Supabase transaction-pooler URI on port 6543",
    );
  } else {
    databaseUrl = parsedDatabaseUrl;
    pass(
      "SUPABASE_DATABASE_URL",
      "uses the Supabase transaction pooler on port 6543",
    );
    if (parsedDatabaseUrl.username.startsWith("postgres.")) {
      warn(
        "Database runtime role",
        "still uses the high-privilege postgres role; create a least-privileged runtime role before real employee data",
      );
    } else {
      pass("Database runtime role", "is not the default postgres owner role");
    }
  }
}

let caCertificate = null;
const encodedCa = process.env.SUPABASE_CA_CERT_BASE64?.trim();
if (!encodedCa) {
  fail(
    "SUPABASE_CA_CERT_BASE64",
    "is required so TLS verifies the Supabase certificate and hostname",
  );
} else {
  try {
    const decoded = Buffer.from(encodedCa, "base64").toString("utf8");
    if (
      !decoded.includes("-----BEGIN CERTIFICATE-----") ||
      !decoded.includes("-----END CERTIFICATE-----")
    ) {
      throw new Error("not a PEM certificate");
    }
    caCertificate = decoded;
    pass("SUPABASE_CA_CERT_BASE64", "contains a PEM certificate");
  } catch {
    fail(
      "SUPABASE_CA_CERT_BASE64",
      "must be the base64 encoding of the Supabase CA PEM file",
    );
  }
}

async function verifyDatabase() {
  if (!databaseUrl || !caCertificate) {
    warn(
      "Live database verification",
      "skipped until the database URL and CA pass",
    );
    return;
  }

  const sql = postgres(databaseUrl.toString(), {
    connect_timeout: 10,
    idle_timeout: 1,
    max: 1,
    prepare: false,
    ssl: {
      ca: caCertificate,
      rejectUnauthorized: true,
      servername: databaseUrl.hostname,
    },
  });

  try {
    const [state] = await sql`
      select
        to_regclass('public.department_manager_assignments') is not null
          as has_department_manager_assignments,
        (
          exists (
            select 1
            from information_schema.columns
            where table_schema = 'public'
              and table_name = 'notification_outbox'
              and column_name = 'approval_action_id'
          )
          and to_regprocedure(
            'public.enqueue_employee_decision_notification()'
          ) is not null
          and exists (
            select 1 from pg_catalog.pg_trigger
            where tgname = 'approval_actions_enqueue_employee_decision'
              and not tgisinternal
          )
        ) as has_employee_decision_notifications,
        (
          exists (
            select 1
            from information_schema.columns
            where table_schema = 'public'
              and table_name = 'employees'
              and column_name = 'birth_date'
          )
          and to_regprocedure(
            'public.enqueue_employee_birthday_notifications()'
          ) is not null
        ) as has_employee_birthday_notifications,
        (
          to_regclass('public.excuse_balance_accounts') is not null
          and to_regclass('public.excuse_balance_ledger') is not null
        ) as has_monthly_excuse_balances,
        (
          exists (
            select 1
            from information_schema.columns
            where table_schema = 'public'
              and table_name = 'approval_actions'
              and column_name = 'coverage_confirmed'
          )
          and exists (
            select 1
            from information_schema.columns
            where table_schema = 'public'
              and table_name = 'approval_actions'
              and column_name = 'balance_verified'
          )
        ) as has_three_stage_approval,
        to_regclass('supabase_migrations.schema_migrations') is not null
          as has_migration_history,
        (
          select count(*)::integer
          from public.users
          where is_active = true and role = 'director'
        ) as active_directors,
        (
          select count(*)::integer
          from public.users
          where is_active = true and role = 'hr_manager'
        ) as active_hr_managers,
        (
          select count(*)::integer
          from public.users
          where is_active = true
            and role in ('manager', 'hr_manager', 'director')
            and (
              lower(split_part(email, '@', 2)) like '%.test'
              or lower(split_part(email, '@', 2)) like '%.invalid'
              or lower(split_part(email, '@', 2)) in (
                'example.com', 'example.net', 'example.org'
              )
            )
        ) as placeholder_reviewers,
        (
          select count(*)::integer
          from public.notification_outbox
          where status in ('queued', 'processing')
        ) as unfinished_notifications,
        (
          select count(*)::integer
          from pg_catalog.pg_tables
          where schemaname = 'public' and rowsecurity = false
        ) as tables_without_rls,
        (
          select count(distinct p.oid)::integer
          from pg_catalog.pg_proc p
          join pg_catalog.pg_namespace n
            on n.oid = p.pronamespace
          cross join lateral aclexplode(
            coalesce(p.proacl, acldefault('f', p.proowner))
          ) acl
          left join pg_catalog.pg_roles r
            on r.oid = acl.grantee
          where n.nspname = 'public'
            and acl.privilege_type = 'EXECUTE'
            and (
              acl.grantee = 0
              or r.rolname in ('anon', 'authenticated')
            )
        ) as browser_executable_functions,
        (
          select count(*)::integer
          from public.departments department
          left join public.department_manager_assignments assignment
            on assignment.department_code = department.code
          left join public.users manager
            on manager.id = assignment.manager_user_id
            and manager.is_active = true
            and manager.role = 'manager'
          where department.is_active = true and manager.id is null
        ) as departments_without_manager,
        (
          select approval_mode
          from public.workflow_preferences
          where id = 1
        ) as approval_mode
    `;

    pass("Supabase connection", "verified with certificate-authenticated TLS");

    if (state?.has_department_manager_assignments) {
      pass("Required schema", "department-manager migration is installed");
    } else {
      fail("Required schema", "latest department-manager migration is missing");
    }

    if (state?.has_employee_decision_notifications) {
      pass(
        "Applicant decision email schema",
        "final approval, rejection, and cancellation notifications are installed",
      );
    } else {
      fail(
        "Applicant decision email schema",
        "migration 018 is missing or incomplete",
      );
    }

    if (state?.has_employee_birthday_notifications) {
      pass(
        "Employee birthday email schema",
        "annual birthday greetings are installed",
      );
    } else {
      fail(
        "Employee birthday email schema",
        "migration 019 is missing or incomplete",
      );
    }

    if (state?.has_monthly_excuse_balances) {
      pass(
        "Monthly excuse balance schema",
        "the 240-minute monthly allowance ledger is installed",
      );
    } else {
      fail(
        "Monthly excuse balance schema",
        "migration 020 is missing or incomplete",
      );
    }

    if (state?.has_three_stage_approval) {
      pass(
        "Three-stage approval schema",
        "supervisor coverage and HR balance verification are installed",
      );
    } else {
      fail(
        "Three-stage approval schema",
        "migration 021 is missing or incomplete",
      );
    }

    if (state?.has_migration_history) {
      const [migrationState] = await sql`
        select version::text
        from supabase_migrations.schema_migrations
        order by version desc
        limit 1
      `;
      if ((migrationState?.version ?? "") >= "202608030021") {
        pass(
          "Migration history",
          `is reconciled through ${migrationState.version}`,
        );
      } else {
        fail(
          "Migration history",
          "exists but does not record the latest required migration 202608030021",
        );
      }
    } else {
      fail(
        "Migration history",
        "is missing; repair versions 202607250001 through the latest applied migration before using db push",
      );
    }

    if ((state?.active_directors ?? 0) >= 1) {
      pass("Director account", "at least one active director exists");
    } else {
      fail("Director account", "no active director exists");
    }

    if ((state?.active_hr_managers ?? 0) >= 1) {
      pass("HR manager account", "at least one active HR manager exists");
    } else {
      fail(
        "HR manager account",
        "no active HR manager exists; create one before resuming intake",
      );
    }

    if ((state?.placeholder_reviewers ?? 0) === 0) {
      pass(
        "Reviewer inboxes",
        "all active reviewer accounts use deliverable domains",
      );
    } else {
      fail(
        "Reviewer inboxes",
        `${state.placeholder_reviewers} active supervisor/HR/director account(s) still use reserved example.test addresses`,
      );
    }

    if ((state?.tables_without_rls ?? 0) === 0) {
      pass("Row-level security", "is enabled on every public table");
    } else {
      fail(
        "Row-level security",
        `${state.tables_without_rls} public table(s) do not have RLS enabled`,
      );
    }

    if ((state?.browser_executable_functions ?? 0) === 0) {
      pass(
        "Browser database grants",
        "no public function is executable by browser roles",
      );
    } else {
      fail(
        "Browser database grants",
        `${state.browser_executable_functions} public function(s) remain executable by PUBLIC, anon, or authenticated; apply migration 014`,
      );
    }

    if ((state?.departments_without_manager ?? 0) === 0) {
      pass(
        "Department routing",
        "every active department has an active Direct Supervisor",
      );
    } else {
      warn(
        "Department routing",
        `${state.departments_without_manager} active department(s) have no active fallback Direct Supervisor`,
      );
    }

    if ((state?.unfinished_notifications ?? 0) === 0) {
      pass("Notification outbox", "has no pending or leased jobs");
    } else {
      warn(
        "Notification outbox",
        `${state.unfinished_notifications} job(s) are queued or processing and should be delivered before cutover`,
      );
    }

    if (state?.approval_mode === "supervisor_then_director") {
      pass(
        "Workflow mode",
        "is configured for Direct Supervisor, HR Manager, then Medical Director",
      );
    } else {
      fail("Workflow mode", "the mandatory three-stage workflow is not active");
    }
  } catch (error) {
    fail(
      "Live database verification",
      `could not complete (${error?.code ?? error?.name ?? "unknown error"})`,
    );
  } finally {
    await sql.end({ timeout: 5 }).catch(() => undefined);
  }
}

await verifyDatabase();

for (const check of checks) {
  const marker =
    check.kind === "pass" ? "PASS" : check.kind === "warn" ? "WARN" : "FAIL";
  console.log(`[${marker}] ${check.label}: ${check.detail}`);
}

const failures = checks.filter((check) => check.kind === "fail").length;
const warnings = checks.filter((check) => check.kind === "warn").length;
console.log(
  `\nDeployment readiness: ${failures} failure(s), ${warnings} warning(s).`,
);
if (failures > 0) process.exitCode = 1;
