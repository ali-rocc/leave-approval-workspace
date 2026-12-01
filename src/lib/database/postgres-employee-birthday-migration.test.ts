import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const migration = fs.readFileSync(
  path.resolve(
    process.cwd(),
    "supabase/migrations/202608020019_employee_birthday_notifications.sql",
  ),
  "utf8",
);

function migrationFunction(name: string): string {
  const match = migration.match(
    new RegExp(
      `create (?:or replace )?function public\\.${name}\\([\\s\\S]*?\\n\\$\\$;`,
      "u",
    ),
  );
  expect(match, `${name} must exist in migration 019`).not.toBeNull();
  return match?.[0] ?? "";
}

describe("employee birthday notification migration", () => {
  it("stores birthdates and models birthday jobs as a distinct subject", () => {
    expect(migration).toContain("add column birth_date date");
    expect(migration).toContain("birthday_employee_id text");
    expect(migration).toContain("birthday_year integer");
    expect(migration).toContain("event_type = 'employee_birthday'");
  });

  it("enqueues one yearly job using the Riyadh calendar", () => {
    const enqueue = migrationFunction(
      "enqueue_employee_birthday_notifications",
    );
    expect(enqueue).toContain("time zone 'Asia/Riyadh'");
    expect(enqueue).toContain("employee-birthday:%s:%s");
    expect(enqueue).toContain("employee.is_active is true");
    expect(enqueue).toContain("on conflict (event_key) do update");
  });

  it("handles leap-day birthdays on February 28 in non-leap years", () => {
    const matcher = migrationFunction("employee_birthday_matches_date");
    expect(matcher).toContain("extract(day from p_birth_date) = 29");
    expect(matcher).toContain("extract(day from p_date) = 28");
    expect(matcher).toContain("make_date");
  });

  it("revalidates active status, email, date, and delivery year", () => {
    const currentness = migrationFunction("notification_is_current");
    expect(currentness).toContain("employee.is_active is true");
    expect(currentness).toContain(
      "lower(trim(employee.email)) = p_job.recipient_email",
    );
    expect(currentness).toContain("p_job.birthday_year = extract");
    expect(currentness).toContain("employee_birthday_matches_date");
  });
});
