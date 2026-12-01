import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

describe("leave category catalog migrations", () => {
  it("uses an idempotent canonical upsert for all supplied Supabase categories", () => {
    const sql = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "supabase/migrations/202608090023_leave_category_catalog.sql",
      ),
      "utf8",
    );

    for (const [code, name] of [
      ["sick_leave", "Sick Leave"],
      ["annual_leave", "Annual Leave"],
      ["emergency_leave", "Emergency Leave"],
      ["scientific_leave", "Scientific Leave"],
      ["maternity_leave", "Maternity Leave"],
      ["bereavement_leave", "Bereavement Leave"],
      ["unpaid_leave", "Unpaid Leave"],
      ["marriage_leave", "Marriage Leave"],
    ]) {
      expect(sql).toContain(`'${code}', '${name}'`);
    }
    expect(sql).toContain("on conflict (code) do update");
    expect(sql).toContain("where code in ('permission', 'other')");
  });
});
