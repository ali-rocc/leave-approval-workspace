import postgres from "postgres";
const args = process.argv.slice(2);
const development = args[0] === "--local";
if (development) args.shift();
const dateOrderIndex = args.findIndex((arg) => arg.startsWith("--date-order="));
const dateOrder =
  dateOrderIndex >= 0
    ? args.splice(dateOrderIndex, 1)[0].slice("--date-order=".length)
    : "MDY";
const [id, name, spreadsheet, worksheet, kind, first, header = "1"] = args;
const trigger = first === "trigger";
const firstRow = trigger ? Number(header) + 1 : Number(first),
  headerRow = Number(header);
if (
  !id ||
  !/^[a-zA-Z0-9_-]{1,100}$/u.test(id) ||
  !name ||
  !/^[a-zA-Z0-9_-]+$/u.test(spreadsheet ?? "") ||
  !/^\d+$/u.test(worksheet ?? "") ||
  !["unified", "leave", "excuse"].includes(kind) ||
  !["MDY", "DMY"].includes(dateOrder) ||
  !Number.isInteger(firstRow) ||
  !Number.isInteger(headerRow) ||
  headerRow < 1 ||
  firstRow <= headerRow ||
  firstRow > 10000000
)
  throw new Error(
    'Usage: node --env-file=<server-env> scripts/intake-source.mjs [--local] <source-id> "Source name" <spreadsheet-id> <numeric-sheet-gid> <unified|leave|excuse> <trigger|first-new-row> [header-row] [--date-order=DMY|MDY]',
  );
const databaseUrl =
  development && process.env.POSTGRES_PASSWORD
    ? `postgresql://leave_calendar:${encodeURIComponent(process.env.POSTGRES_PASSWORD)}@127.0.0.1:54322/leave_calendar`
    : development
      ? undefined
      : process.env.SUPABASE_DATABASE_URL;
if (!databaseUrl)
  throw new Error(
    "SUPABASE_DATABASE_URL is required; this command never loads .env.local implicitly",
  );
const url = new URL(databaseUrl);
const local = ["localhost", "127.0.0.1", "postgres"].includes(url.hostname);
const sql = postgres(databaseUrl, {
  max: 1,
  prepare: false,
  ssl: local
    ? false
    : process.env.SUPABASE_CA_CERT_BASE64
      ? {
          ca: Buffer.from(
            process.env.SUPABASE_CA_CERT_BASE64,
            "base64",
          ).toString("utf8"),
          rejectUnauthorized: true,
        }
      : "require",
});
try {
  await sql`insert into public.intake_sources (id,name,spreadsheet_id,worksheet_id,source_kind,header_row,first_row,next_row,intake_mode,date_order)
    values (${id},${name},${spreadsheet},${worksheet},${kind},${headerRow},${firstRow},${firstRow},${trigger ? "trigger" : "rows"},${dateOrder})`;
  console.log(
    `Registered ${id} ${trigger ? "for Google Sheets Trigger responses" : `starting at physical row ${firstRow}`}. Existing sources were not modified.`,
  );
} finally {
  await sql.end();
}
