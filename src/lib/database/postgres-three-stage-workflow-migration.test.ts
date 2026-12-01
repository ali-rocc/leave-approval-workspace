import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const migration = fs.readFileSync(
  path.resolve(
    process.cwd(),
    "supabase/migrations/202608030021_three_stage_approval_workflow.sql",
  ),
  "utf8",
);

function migrationFunction(name: string): string {
  const match = migration.match(
    new RegExp(
      `create(?: or replace)? function public\\.${name}\\([\\s\\S]*?\\n\\$\\$;`,
      "u",
    ),
  );
  expect(match, `${name} must be defined by migration 021`).not.toBeNull();
  return match?.[0] ?? "";
}

describe("three-stage approval workflow migration", () => {
  it("adds the HR role, HR stage, and immutable verification evidence", () => {
    expect(migration).toContain(
      "role in ('viewer', 'manager', 'hr_manager', 'director')",
    );
    expect(migration).toContain("'hr_review'");
    expect(migration).toContain("add column coverage_confirmed boolean");
    expect(migration).toContain("add column balance_verified boolean");
    expect(migration).toContain(
      "Supervisor and HR review stages cannot be bypassed",
    );
  });

  it("forces new and pending work into the staged workflow", () => {
    expect(migration).toContain(
      "set approval_mode = 'supervisor_then_director',",
    );
    expect(migration).toContain("version = version + 1");
    expect(migration).toContain("where status = 'pending'");
    expect(migrationFunction("enforce_three_stage_request_cycle")).toContain(
      "new.approval_mode := 'supervisor_then_director'",
    );
    expect(
      migrationFunction("enforce_three_stage_workflow_preference"),
    ).toContain("workflow_preferences_three_stage_required");
  });

  it("routes supervisor approval to HR and HR approval to the director", () => {
    const followup = migrationFunction("enqueue_followup_request_review");
    expect(followup).toContain("new.stage = 'supervisor_review'");
    expect(followup).toContain("where role = 'hr_manager'");
    expect(followup).toContain("'hr_review', request_row, recipient");
    expect(followup).toContain("new.stage = 'hr_review'");
    expect(followup).toContain("'director_review', request_row, recipient");
    expect(followup).toContain("'unassigned_hr_review'");
  });

  it("updates wrapped currentness without replacing the birthday wrapper", () => {
    const currentness = migrationFunction(
      "notification_is_current_without_birthdays",
    );
    expect(currentness).toContain("p_job.event_type = 'hr_review'");
    expect(currentness).toContain("p_job.event_type = 'unassigned_hr_review'");
    expect(migration).not.toMatch(
      /create or replace function public\.notification_is_current\(/u,
    );
    expect(migration).toContain("'employee_birthday'");
  });

  it("requeues every pending request after its version bump", () => {
    expect(migration).toContain("workflow-021:manager:");
    expect(migration).toContain("workflow-021:hr:");
    expect(migration).toContain("workflow-021:unassigned-hr:");
    expect(migration).toContain("workflow-021:director:");
  });
});
