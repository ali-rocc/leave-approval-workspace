import fs from "node:fs";
import path from "node:path";
import {
  connect,
  targetConnection,
  inspectDatabase,
  root,
} from "./supabase-test-config.mjs";

const reviewed = [
  "202608080022_bereavement_leave_category.sql",
  "202608090023_leave_category_catalog.sql",
  "202611140024_submission_intake.sql",
  "202611150025_trigger_submission_intake.sql",
  "202611160026_intake_source_date_order.sql",
  "202611170027_request_review_later.sql",
  "202611220028_service_year_leave.sql",
];

async function main() {
  const target = targetConnection();
  const sql = connect(target);
  try {
    const state = await inspectDatabase(sql);
    const baseline = fs
      .readdirSync(path.join(root, "supabase/migrations"))
      .filter(
        (file) => file.endsWith(".sql") && file.split("_")[0] <= "202608030021",
      )
      .map((file) => file.split("_")[0]);
    if (baseline.some((v) => !state.migrations.includes(v)))
      throw new Error(
        "Restore and verify the production baseline through migration 021 before upgrading the test copy.",
      );
    const pending = reviewed.filter(
      (file) => !state.migrations.includes(file.split("_")[0]),
    );
    console.log(JSON.stringify({ testProject: target.ref, pending }, null, 2));
    if (!process.argv.includes("--apply")) {
      console.log(
        "Read-only plan. Use --apply to upgrade only the NEW test copy.",
      );
      return;
    }
    await sql.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtext('supabase-test-migrations'))`;
      for (const file of pending) {
        const version = file.split("_")[0];
        const existing =
          await tx`select version from supabase_migrations.schema_migrations where version=${version}`;
        if (existing.length) continue;
        const source = fs.readFileSync(
          path.join(root, "supabase/migrations", file),
          "utf8",
        );
        await tx.unsafe(source);
        await tx`insert into supabase_migrations.schema_migrations (version, name, statements)
          values (${version}, ${file.slice(version.length + 1, -4)}, array[${source}])`;
      }
    });
    console.log(JSON.stringify({ appliedToTest: pending, sourceWrites: 0 }));
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((error) => {
  console.error(
    error.name === "PostgresError"
      ? `Test migration failed (PostgreSQL ${error.code}); the transaction was rolled back.`
      : error.message.replace(
          /postgres(?:ql)?:\/\/[^\s]+/gu,
          "[redacted connection]",
        ),
  );
  process.exitCode = 1;
});
