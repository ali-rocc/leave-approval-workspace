import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const migration = fs.readFileSync(
  path.resolve(
    process.cwd(),
    "supabase/migrations/202607270013_department_manager_assignments.sql",
  ),
  "utf8",
);

function functionBody(name: string, nextMarker: string): string {
  const start = migration.indexOf(
    `create or replace function public.${name}()`,
  );
  const end = migration.indexOf(nextMarker, start + 1);

  expect(start, `${name} must exist`).toBeGreaterThanOrEqual(0);
  expect(end, `${name} must end before ${nextMarker}`).toBeGreaterThan(start);
  return migration.slice(start, end);
}

describe("department manager routing migration", () => {
  it("creates one versioned assignment per department and an immutable audit log", () => {
    expect(migration).toContain(
      "create table public.department_manager_assignments",
    );
    expect(migration).toContain("department_code text primary key");
    expect(migration).toContain(
      "manager_user_id text references public.users(id)",
    );
    expect(migration).toContain("version integer not null default 1");
    expect(migration).toContain(
      "create table public.department_manager_assignment_events",
    );
    expect(migration).toContain(
      "for each row execute function public.prevent_immutable_change()",
    );
    expect(migration).toContain(
      "after insert on public.departments\nfor each row execute function public.create_department_manager_assignment()",
    );
  });

  it("keeps both routing tables private behind the server repository", () => {
    for (const table of [
      "department_manager_assignments",
      "department_manager_assignment_events",
    ]) {
      expect(migration).toContain(
        `alter table public.${table} enable row level security`,
      );
      expect(migration).toContain(
        `revoke all on public.${table} from anon, authenticated`,
      );
    }
  });

  it("resolves the submitted supervisor first and the department default second", () => {
    const resolver = functionBody(
      "resolve_new_request_manager",
      "create trigger leave_requests_resolve_manager",
    );
    const supervisorLookup = resolver.indexOf(
      "new.supervisor_email is not null",
    );
    const departmentLookup = resolver.indexOf(
      "from public.department_manager_assignments assignment",
    );

    expect(supervisorLookup).toBeGreaterThanOrEqual(0);
    expect(departmentLookup).toBeGreaterThan(supervisorLookup);
    expect(resolver).toContain(
      "where lower(email) = lower(trim(new.supervisor_email))",
    );
    expect(resolver).toContain(
      "where assignment.department_code = new.department_code",
    );
    expect(resolver).toContain("and role = 'manager'");
    expect(resolver).toContain("and is_active is true");
  });

  it("routes initial and reopened notifications from the request assignment snapshot", () => {
    const initial = functionBody(
      "enqueue_initial_request_review",
      "create or replace function public.enqueue_date_change_review()",
    );
    const followup = functionBody(
      "enqueue_followup_request_review",
      "create or replace function public.enqueue_assignee_account_change_review()",
    );

    expect(initial).toContain("new.assigned_manager_user_id");
    expect(initial).not.toContain("new.supervisor_email");
    expect(followup).toContain("request_row.assigned_manager_user_id");
    expect(followup).not.toContain("request_row.supervisor_email");
    expect(followup).toContain("new.action <> 'reopen'");
  });

  it("uses the same assignment snapshot for pending date corrections", () => {
    const dateChange = functionBody(
      "enqueue_date_change_review",
      "create or replace function public.enqueue_followup_request_review()",
    );

    expect(dateChange).toContain("request_row.assigned_manager_user_id");
    expect(dateChange).not.toContain("request_row.supervisor_email");
    expect(dateChange).toContain("request_row.status <> 'pending'");
    expect(dateChange).toContain("'manager_review', request_row, recipient");
  });

  it("does not silently rewrite existing pending request ownership", () => {
    expect(migration).not.toMatch(
      /update\s+public\.leave_requests\s+set\s+assigned_manager_user_id/i,
    );
    expect(migration).not.toMatch(
      /update\s+public\.leave_requests[\s\S]{0,300}where\s+status\s*=\s*'pending'/i,
    );
  });
});
