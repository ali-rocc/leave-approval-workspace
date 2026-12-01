import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const migration = fs.readFileSync(
  path.resolve(
    process.cwd(),
    "supabase/migrations/202607280016_employee_department_memberships.sql",
  ),
  "utf8",
);

describe("employee department membership migration", () => {
  it("creates Accounting and Inventory without storing employee PII", () => {
    expect(migration).toContain("('accounting', 'Accounting', true)");
    expect(migration).toContain("('inventory', 'Inventory', true)");
    expect(migration).not.toMatch(/@(?:gmail|hotmail)\.com/iu);
  });

  it("backfills and preserves every primary department membership", () => {
    expect(migration).toContain(
      "select id, department_code\nfrom public.employees",
    );
    expect(migration).toContain(
      "employees_ensure_primary_department_membership",
    );
    expect(migration).toContain(
      "employee_primary_department_membership_required",
    );
  });

  it("keeps the membership table server-only", () => {
    expect(migration).toContain(
      "alter table public.employee_department_memberships enable row level security",
    );
    expect(migration).toContain(
      "revoke all on public.employee_department_memberships from anon, authenticated",
    );
  });

  it("is safe for the CLI to record after a guarded direct reconciliation", () => {
    expect(migration).toContain(
      "create table if not exists public.employee_department_memberships",
    );
    expect(migration).toContain(
      "create index if not exists employee_department_memberships_department_idx",
    );
    expect(migration).toContain("create or replace function");
    expect(migration).toContain("drop trigger if exists");
  });

  it("removes the transitional Administration department only when empty", () => {
    expect(migration).toContain("where department.code = 'administration'");
    expect(migration).toContain("and not exists");
  });
});
