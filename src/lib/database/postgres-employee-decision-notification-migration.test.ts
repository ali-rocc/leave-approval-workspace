import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const migration = fs.readFileSync(
  path.resolve(
    process.cwd(),
    "supabase/migrations/202607300018_employee_decision_notifications.sql",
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
  expect(match, `${name} must exist in migration 018`).not.toBeNull();
  return match?.[0] ?? "";
}

describe("employee decision notification migration", () => {
  it("models decision jobs separately from review and account messages", () => {
    expect(migration).toContain(
      "approval_action_id bigint\n    references public.approval_actions(id) on delete cascade",
    );
    for (const eventType of [
      "employee_approved",
      "employee_rejected",
      "employee_cancelled",
    ]) {
      expect(migration).toContain(`'${eventType}'`);
    }
    expect(migration).toContain("notification_outbox_subject_check");
  });

  it("enqueues only matching final actions with an action-id idempotency key", () => {
    const enqueue = migrationFunction("enqueue_employee_decision_notification");

    expect(enqueue).toContain("request.status = 'approved'");
    expect(enqueue).toContain("request.status = 'rejected'");
    expect(enqueue).toContain("request.status = 'cancelled'");
    expect(enqueue).toContain("format('employee-decision:%s', new.id)");
    expect(enqueue).toContain("new.id,");
    expect(enqueue).toContain("on conflict (event_key) do nothing");
    expect(migration).toContain("after insert on public.approval_actions");
  });

  it("keeps only the latest matching outcome deliverable after status changes", () => {
    const currentness = migrationFunction("notification_is_current");

    expect(currentness).toContain("request.status = 'approved'");
    expect(currentness).toContain("request.status = 'rejected'");
    expect(currentness).toContain("request.status = 'cancelled'");
    expect(currentness).toContain(
      "action.approval_cycle = p_job.approval_cycle",
    );
    expect(currentness).toContain(
      "lower(trim(request.employee_email))\n            = lower(trim(p_job.recipient_email))",
    );
  });

  it("claims the action note without exposing the original request reason", () => {
    const claim = migrationFunction("claim_email_notification_jobs");

    expect(claim).toContain("decision_reason text");
    expect(claim).toContain("decision_action.note");
    expect(claim).not.toContain("request.reason");
    expect(migration).toContain(
      "grant execute on function public.claim_email_notification_jobs(integer, text, integer)\n  to service_role",
    );
  });
});
