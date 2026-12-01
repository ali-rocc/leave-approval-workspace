import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { describe, expect, it } from "vitest";

describe("bereavement category forward migrations", () => {
  it("applies the SQLite migration and exposes one active canonical category", () => {
    const database = new DatabaseSync(":memory:");
    try {
      const migrations = fs
        .readdirSync(path.resolve(process.cwd(), "database/migrations"))
        .filter((name) => name.endsWith(".sql"))
        .sort()
        .map((name) =>
          fs.readFileSync(
            path.resolve(process.cwd(), "database/migrations", name),
            "utf8",
          ),
        )
        .join("\n");
      database.exec("pragma foreign_keys = on");
      database.exec(migrations);

      expect(
        database
          .prepare(
            "select code, name, is_active from leave_categories where code = 'bereavement_leave'",
          )
          .get(),
      ).toEqual({
        code: "bereavement_leave",
        is_active: 1,
        name: "Bereavement Leave",
      });
    } finally {
      database.close();
    }
  });

  it("uses an idempotent canonical upsert in the Supabase migration", () => {
    const sql = fs.readFileSync(
      path.resolve(
        process.cwd(),
        "supabase/migrations/202608080022_bereavement_leave_category.sql",
      ),
      "utf8",
    );
    expect(sql).toContain("'bereavement_leave'");
    expect(sql).toContain("'Bereavement Leave'");
    expect(sql).toContain("on conflict (code) do update");
  });
});
