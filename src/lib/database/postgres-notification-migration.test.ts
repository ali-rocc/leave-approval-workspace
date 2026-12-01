import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const migration = fs.readFileSync(
  path.resolve(
    process.cwd(),
    "supabase/migrations/202607270011_preserve_account_notification_delivery.sql",
  ),
  "utf8",
);

const departmentRoutingMigration = fs.readFileSync(
  path.resolve(
    process.cwd(),
    "supabase/migrations/202607270013_department_manager_assignments.sql",
  ),
  "utf8",
);

function migrationFunction(name: string): string {
  const match = departmentRoutingMigration.match(
    new RegExp(
      `create or replace function public\\.${name}\\(\\)[\\s\\S]*?\\n\\$\\$;`,
      "u",
    ),
  );
  expect(match, `${name} must exist in migration 013`).not.toBeNull();
  return match?.[0] ?? "";
}

describe("account email notification retarget migration", () => {
  it("retargets every account-bound approval event and invalidates old leases", () => {
    expect(migration).toContain("recipient_email = lower(new.email)");
    expect(migration).toContain("lease_token = null");
    expect(migration).toContain("lease_expires_at = null");

    for (const eventType of [
      "manager_review",
      "director_review",
      "director_submission_notice",
      "unassigned_request",
    ]) {
      expect(migration).toContain(`'${eventType}'`);
    }
  });

  it("does not recreate assigned-manager work for an email-only update", () => {
    expect(migration).toContain(
      "after update of role, is_active on public.users",
    );
    expect(migration).not.toContain(
      "after update of email, role, is_active on public.users",
    );
  });

  it("repairs only migration-010 cancellations without duplicating replacements", () => {
    expect(migration).toContain(
      "job.last_error = 'Account email changed before delivery'",
    );
    expect(migration).toContain(
      "replacement.status in ('queued', 'processing', 'sent')",
    );
    expect(migration).toContain("not public.notification_is_current(job)");
  });
});

describe("department manager notification routing migration", () => {
  it("resolves the submitted supervisor before the department fallback", () => {
    const resolver = migrationFunction("resolve_new_request_manager");
    const submittedSupervisor = resolver.indexOf(
      "new.supervisor_email is not null",
    );
    const departmentFallback = resolver.indexOf(
      "from public.department_manager_assignments assignment",
    );

    expect(submittedSupervisor).toBeGreaterThan(-1);
    expect(departmentFallback).toBeGreaterThan(submittedSupervisor);
    expect(resolver).toContain("and role = 'manager'");
    expect(resolver).toContain("and is_active is true");
  });

  it("routes every first-stage notification from the request snapshot", () => {
    for (const functionName of [
      "enqueue_initial_request_review",
      "enqueue_date_change_review",
      "enqueue_followup_request_review",
    ]) {
      const routing = migrationFunction(functionName);
      expect(routing).toContain("assigned_manager_user_id");
      expect(routing).not.toContain("supervisor_email");
      expect(routing).toContain("'manager_review'");
    }
  });

  it("keeps director coverage for assigned and unassigned requests", () => {
    const initialRouting = migrationFunction("enqueue_initial_request_review");

    expect(initialRouting).toContain("'director_submission_notice'");
    expect(initialRouting).toContain("'unassigned_request'");
    expect(initialRouting).toContain("where role = 'director'");
    expect(initialRouting).toContain("and is_active is true");
    expect(initialRouting).toContain("'direct-primary:");
    expect(initialRouting).toContain("'direct-director:");
  });

  it("snapshots only new requests and does not rewrite existing request routing", () => {
    expect(departmentRoutingMigration).toContain(
      "before insert on public.leave_requests",
    );
    expect(departmentRoutingMigration).not.toContain(
      "update public.leave_requests",
    );
  });
});
