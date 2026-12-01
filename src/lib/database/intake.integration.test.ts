import fs from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  actOnSubmission,
  getIntakeCheckpoint,
  getSubmissionDetail,
  listSubmissions,
  processIntakeSubmissions,
  receiveSubmission,
  submissionSummary,
} from "./intake-repository";
import { createLocalUserPostgres } from "./postgres-auth-repository";
import { createRosterEmployeePostgres } from "./postgres-employee-repository";
import { listEmployeeDepartmentsPostgres } from "./postgres-employee-repository";
import { createDepartment, listDepartments } from "./department-repository";
import {
  listDepartmentManagerSettingsPostgres,
  listManagedDepartmentCodesPostgres,
  updateDepartmentManagerAssignmentPostgres,
} from "./postgres-department-manager-repository";
import {
  createLeaveCategory,
  listLeaveCategories,
} from "./leave-category-repository";
import {
  getCalendarSettingsPostgres,
  updateCalendarSettingsPostgres,
  getCalendarEventsPostgres,
} from "./postgres-calendar-repository";
import type { PostgresClient } from "./postgres";
import type { AuthUser } from "@/lib/domain/auth";
import { submissionQuerySchema, type FormValues } from "@/lib/domain/intake";

const url = process.env.INTAKE_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
let sql: PostgresClient;
let director: AuthUser, manager: AuthUser, hr: AuthUser, otherManager: AuthUser;
const valid: FormValues = {
  requestKind: "Excuse",
  employeeName: "Intake Sample",
  employeeEmail: "intake@example.test",
  departmentCode: "nursing",
  startDate: "11/20/2026",
  startTime: "14:00",
  endTime: "15:00",
  duration: "1 hour",
  replacementAvailability: "Yes",
  reason: "Synthetic test",
  submittedAt: "11/14/2026 10:00:00",
};
const receive = (rowNumber: number, fields: FormValues = valid) =>
  receiveSubmission(sql, { sourceId: "test", rowNumber, fields });
const detail = (id: string) => getSubmissionDetail(sql, director, id);

suite.sequential("durable intake with real Postgres", () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (
      !["localhost", "127.0.0.1"].includes(parsed.hostname) ||
      parsed.pathname !== "/intake_smoke"
    )
      throw new Error("Use an isolated local intake_smoke database");
    sql = postgres(url!, { max: 5, prepare: false, onnotice: () => {} });
    await sql.unsafe(
      "drop schema if exists public cascade; create schema public",
    );
    for (const file of fs
      .readdirSync("supabase/migrations")
      .filter((f) => f.endsWith(".sql"))
      .sort())
      await sql.unsafe(
        fs.readFileSync(path.join("supabase/migrations", file), "utf8"),
      );
    const user = (role: AuthUser["role"], name: string) =>
      createLocalUserPostgres(sql, {
        role,
        displayName: name,
        email: `${name}@example.test`,
        password: "Synthetic test password 123!",
      });
    director = await user("director", "director");
    manager = await user("manager", "supervisor");
    hr = await user("hr_manager", "hr");
    otherManager = await user("manager", "other");
    await sql`update public.department_manager_assignments set manager_user_id = ${manager.id} where department_code = 'nursing'`;
    await createRosterEmployeePostgres(
      sql,
      {
        displayName: "Intake Sample",
        email: "intake@example.test",
        departmentCode: "nursing",
        aliases: [],
      },
      director.id,
    );
    await createRosterEmployeePostgres(
      sql,
      {
        displayName: "Other Employee",
        email: "other.employee@example.test",
        departmentCode: "nursing",
        aliases: [],
      },
      director.id,
    );
    await sql`insert into public.intake_sources (id,name,spreadsheet_id,worksheet_id,source_kind,first_row,next_row) values ('test','Test','synthetic','0','unified',2,2)`;
  }, 30000);
  afterAll(async () => {
    await sql?.end();
  });

  it("does not skip gaps and accepts a replay exactly once", async () => {
    const third = await receive(3);
    expect((await getIntakeCheckpoint(sql, "test")).nextRow).toBe(2);
    const second = await receive(2, {
      ...valid,
      employeeEmail: "bad-email",
      endTime: "15:30",
    });
    expect((await getIntakeCheckpoint(sql, "test")).nextRow).toBe(4);
    expect(await receive(3)).toMatchObject({
      replay: true,
      submissionId: third.submissionId,
    });
    await expect(
      receive(3, { ...valid, reason: "edited original" }),
    ).rejects.toMatchObject({ code: "SOURCE_ROW_CHANGED" });
    const outcomes = await processIntakeSubmissions(sql);
    expect(outcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          submissionId: third.submissionId,
          state: "processed",
        }),
        expect.objectContaining({
          submissionId: second.submissionId,
          state: "needs_attention",
        }),
      ]),
    );
    const bad = await detail(second.submissionId);
    expect(bad.applicant_email).toBe("intake@example.test");
    expect(bad.assigned_supervisor_id).toBe(manager.id);
    expect(bad.notifications.map((n) => n.recipient_email).sort()).toEqual(
      [director.email, hr.email, "intake@example.test"].sort(),
    );
    await expect(
      getSubmissionDetail(sql, manager, bad.id),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      getSubmissionDetail(sql, otherManager, bad.id),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      listSubmissions(
        sql,
        { ...manager, role: "viewer" },
        submissionQuerySchema.parse({}),
      ),
    ).rejects.toMatchObject({ status: 403 });
    await expect(submissionSummary(sql, manager)).rejects.toMatchObject({
      status: 403,
    });
    expect((await submissionSummary(sql, hr)).needs_attention).toBe(1);
    await expect(
      actOnSubmission(sql, manager, bad.id, {
        action: "dismiss",
        version: bad.version,
        note: "No access",
        confirmEmail: false,
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      actOnSubmission(sql, hr, bad.id, {
        action: "retry",
        version: 1,
        note: "Stale",
        confirmEmail: false,
      }),
    ).rejects.toMatchObject({ code: "STALE_VERSION" });
    const fixed = await actOnSubmission(sql, hr, bad.id, {
      action: "correct_retry",
      version: bad.version,
      fields: { employeeEmail: valid.employeeEmail, endTime: valid.endTime },
      note: "Confirmed times with applicant",
      confirmEmail: false,
    });
    expect(fixed.state).toBe("processed");
    expect(fixed.original_values.employeeEmail).toBe("bad-email");
    expect(fixed.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actor_name: hr.displayName,
          note: "Confirmed times with applicant",
          changes: expect.objectContaining({
            employeeEmail: {
              before: "bad-email",
              after: "intake@example.test",
            },
          }),
        }),
      ]),
    );
    expect(fixed.notifications.every((n) => n.status === "cancelled")).toBe(
      true,
    );
    await expect(
      sql`update public.intake_submissions set original_values = '{}' where id = ${fixed.id}`,
    ).rejects.toThrow("immutable");
    await expect(
      sql`delete from public.intake_submission_events where submission_id = ${fixed.id}`,
    ).rejects.toThrow("immutable");
    const [request] =
      await sql`select status, assigned_manager_user_id from public.leave_requests where id = ${fixed.request_id}`;
    expect(request).toMatchObject({
      status: "pending",
      assigned_manager_user_id: manager.id,
    });
  });

  it("holds conflicting identities and requires confirmation of an alternate email", async () => {
    const conflict = await receive(4, {
      ...valid,
      employeeEmail: "other.employee@example.test",
    });
    const alternate = await receive(5, {
      ...valid,
      employeeEmail: "alternate@example.test",
    });
    await processIntakeSubmissions(sql);
    const a = await detail(conflict.submissionId);
    expect(a.applicant_email).toBeNull();
    expect(
      a.notifications.every((n) => n.event_type === "submission_staff_issue"),
    ).toBe(true);
    const b = await detail(alternate.submissionId);
    expect(b.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: "EMAIL_MISMATCH" }),
      ]),
    );
    expect(b.applicant_email).toBe("intake@example.test");
    const confirmed = await actOnSubmission(sql, hr, b.id, {
      action: "correct_retry",
      version: b.version,
      note: "Verified alternate with employee",
      confirmEmail: true,
    });
    expect(confirmed.state).toBe("processed");
    const [employee] =
      await sql`select email from public.employees where id = ${confirmed.employee_id}`;
    expect(employee?.email).toBe("intake@example.test");
    const dismissed = await actOnSubmission(sql, director, a.id, {
      action: "dismiss",
      version: a.version,
      note: "Not this employee",
      confirmEmail: false,
    });
    expect(dismissed.state).toBe("dismissed");
  });

  it("rolls back request creation on technical errors and recovers without another row", async () => {
    await sql.unsafe(
      "create function public.intake_test_fault() returns trigger language plpgsql as $$ begin raise exception 'test fault'; end $$; create trigger intake_test_fault after insert on public.leave_requests for each row execute function public.intake_test_fault()",
    );
    const receipt = await receive(6);
    await processIntakeSubmissions(sql, { id: receipt.submissionId });
    const failed = await detail(receipt.submissionId);
    expect(failed.state).toBe("retry_pending");
    expect(failed.request_id).toBeNull();
    expect(failed.notifications).toHaveLength(0);
    expect(
      await processIntakeSubmissions(sql, { id: receipt.submissionId }),
    ).toEqual([]);
    await sql.unsafe(
      "drop trigger intake_test_fault on public.leave_requests; drop function public.intake_test_fault()",
    );
    await sql`update public.intake_submissions set next_attempt_at = now() where id = ${receipt.submissionId}`;
    await Promise.all([
      processIntakeSubmissions(sql),
      processIntakeSubmissions(sql),
    ]);
    expect((await detail(receipt.submissionId)).state).toBe("processed");
    const [count] =
      await sql`select count(*)::int as total from public.leave_requests where external_request_id = ${`intake:${receipt.submissionId}`}`;
    expect(count?.total).toBe(1);
  });

  it("claims only current issue notifications with exclusive leases", async () => {
    const receipt = await receive(7, { ...valid, duration: "2 hours" });
    await processIntakeSubmissions(sql);
    const legacy =
      await sql`select event_type from public.claim_email_notification_jobs(25, 'legacy', 300)`;
    expect(legacy.every((j) => !j.event_type.startsWith("submission_"))).toBe(
      true,
    );
    const claims = await Promise.all([
      sql`select * from public.claim_intake_notification_jobs(25, 'a', 300)`,
      sql`select * from public.claim_intake_notification_jobs(25, 'b', 300)`,
    ]);
    const ids = claims.flat().map((j) => j.id);
    expect(ids.length).toBe(3);
    expect(new Set(ids).size).toBe(3);
    const job = claims.flat()[0]!;
    const [ack] =
      await sql`select public.ack_email_notification_job(${job.id}::uuid, ${job.lease_token}::uuid, 'test-email') as ok`;
    expect(ack?.ok).toBe(true);
    expect(
      (await detail(receipt.submissionId)).notifications.some(
        (n) => n.status === "sent",
      ),
    ).toBe(true);
  });

  it("exhausts technical retries into staff attention without applicant mail", async () => {
    const receipt = await receive(8);
    await sql.unsafe(
      "create function public.intake_test_fault() returns trigger language plpgsql as $$ begin raise exception 'test fault'; end $$; create trigger intake_test_fault after insert on public.leave_requests for each row execute function public.intake_test_fault()",
    );
    await sql`update public.intake_submissions set attempts=7 where id=${receipt.submissionId}`;
    try {
      await processIntakeSubmissions(sql, { id: receipt.submissionId });
    } finally {
      await sql.unsafe(
        "drop trigger intake_test_fault on public.leave_requests; drop function public.intake_test_fault()",
      );
    }
    const exhausted = await detail(receipt.submissionId);
    expect(exhausted).toMatchObject({
      state: "needs_attention",
      category: "technical",
      attempts: 8,
      next_attempt_at: null,
      request_id: null,
    });
    expect(exhausted.notifications).toHaveLength(2);
    expect(
      exhausted.notifications.every(
        (n) => n.event_type === "submission_staff_issue",
      ),
    ).toBe(true);
  });

  it("holds an unidentifiable applicant with invalid email and accepts valid leave", async () => {
    const bad = await receive(9, {
      ...valid,
      employeeName: "Unknown",
      employeeEmail: "wrong",
    });
    const good = await receive(10, {
      ...valid,
      requestKind: "Leave",
      leaveCategory: "Sick Leave",
      startDate: "11/21/2026",
      endDate: "11/21/2026",
      startTime: "",
      endTime: "",
    });
    await processIntakeSubmissions(sql);
    expect((await detail(bad.submissionId)).applicant_email).toBeNull();
    const staffAlerts =
      await sql`select recipient_user_id from public.notification_outbox where intake_submission_id=${bad.submissionId} and event_type='submission_staff_issue'`;
    expect(staffAlerts.map((alert) => alert.recipient_user_id)).toEqual(
      expect.arrayContaining([hr.id, director.id]),
    );
    expect(
      (await detail(bad.submissionId)).notifications.every(
        (n) => n.event_type === "submission_staff_issue",
      ),
    ).toBe(true);
    expect(await detail(good.submissionId)).toMatchObject({
      state: "processed",
      request_kind: "leave",
    });
  });

  it("clears supervisor routing after an unmatched correction and keeps issue details private", async () => {
    const receipt = await receive(11, { ...valid, employeeEmail: "wrong" });
    await processIntakeSubmissions(sql);
    const before = await detail(receipt.submissionId);
    expect(before.assigned_supervisor_id).toBe(manager.id);
    const after = await actOnSubmission(sql, hr, before.id, {
      action: "correct_retry",
      version: before.version,
      note: "Identity and department require a new review",
      fields: {
        departmentCode: "accounting",
        employeeName: "Unidentified applicant",
      },
      confirmEmail: false,
    });
    expect(after.assigned_supervisor_id).toBeNull();
    expect(after.employee_id).toBeNull();
    await expect(
      getSubmissionDetail(sql, manager, after.id),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("receives Google Sheets Trigger events without invented row numbers and deduplicates retries", async () => {
    await sql`insert into public.intake_sources (id,name,spreadsheet_id,worksheet_id,source_kind,first_row,next_row,intake_mode)
      values ('trigger-test','Trigger test','trigger-synthetic','0','unified',2,2,'trigger')`;
    const event = {
      sourceId: "trigger-test",
      fields: {
        ...valid,
        submittedAt: "11/15/2026 10:01:00",
        employeeEmail: "invalid",
      },
    };
    const receipt = await receiveSubmission(sql, event);
    expect(await receiveSubmission(sql, event)).toMatchObject({
      submissionId: receipt.submissionId,
      replay: true,
    });
    const [stored] =
      await sql`select row_number,trigger_key,original_values from public.intake_submissions where id=${receipt.submissionId}`;
    if (!stored) throw new Error("Expected a saved trigger receipt");
    expect(stored.row_number).toBeNull();
    expect(stored.trigger_key).toMatch(/^[a-f0-9]{64}$/);
    expect(stored.original_values.employeeEmail).toBe("invalid");
    const next = await receiveSubmission(sql, {
      ...event,
      fields: { ...event.fields, submittedAt: "11/15/2026 10:02:00" },
    });
    expect(next.submissionId).not.toBe(receipt.submissionId);
    await expect(
      receiveSubmission(sql, { ...event, rowNumber: 2 }),
    ).rejects.toMatchObject({ code: "SOURCE_MODE_MISMATCH" });
    await expect(
      receiveSubmission(sql, { sourceId: "test", fields: valid }),
    ).rejects.toMatchObject({ code: "SOURCE_MODE_MISMATCH" });
  });

  it("processes day-first forms and retries saved date failures using the source setting", async () => {
    await sql`insert into public.intake_sources (id,name,spreadsheet_id,worksheet_id,source_kind,first_row,next_row,intake_mode)
      values ('dmy-test','Day-first test','dmy-synthetic','0','unified',2,2,'trigger')`;
    const event = {
      sourceId: "dmy-test",
      fields: {
        ...valid,
        requestKind: "Leave",
        leaveCategory: "Sick Leave",
        startDate: "18/11/2026",
        endDate: "01/12/2026",
        startTime: "",
        endTime: "",
        submittedAt: "16/11/2026 17:03:18",
      },
    };
    const receipt = await receiveSubmission(sql, event);
    await processIntakeSubmissions(sql, { id: receipt.submissionId });
    const before = await detail(receipt.submissionId);
    expect(before.state).toBe("needs_attention");
    expect(before.issues.map((i) => i.field)).toEqual(
      expect.arrayContaining(["startDate", "submittedAt"]),
    );
    await sql`update public.intake_sources set date_order='DMY' where id='dmy-test'`;
    const retried = await actOnSubmission(sql, hr, before.id, {
      action: "retry",
      version: before.version,
      note: "Corrected the source sheet date order",
      confirmEmail: false,
    });
    expect(retried).toMatchObject({
      state: "processed",
      issues: [],
      original_values: event.fields,
      current_values: event.fields,
    });
    const [request] =
      await sql`select start_date::text,end_date::text,status from public.leave_requests where id=${retried.request_id}`;
    expect(request).toMatchObject({
      start_date: "2026-11-18",
      end_date: "2026-12-01",
      status: "pending",
    });
    expect(await receiveSubmission(sql, event)).toMatchObject({
      submissionId: before.id,
      replay: true,
    });

    const good = await receiveSubmission(sql, {
      sourceId: "dmy-test",
      fields: {
        ...valid,
        startDate: "20/11/2026",
        submittedAt: "16/11/2026 17:04:18",
      },
    });
    const bad = await receiveSubmission(sql, {
      sourceId: "dmy-test",
      fields: {
        ...valid,
        startDate: "20/11/2026",
        endTime: "13:00",
        submittedAt: "16/11/2026 17:05:18",
      },
    });
    await processIntakeSubmissions(sql, { id: good.submissionId });
    await processIntakeSubmissions(sql, { id: bad.submissionId });
    expect(await detail(good.submissionId)).toMatchObject({
      state: "processed",
      request_kind: "excuse",
      issues: [],
    });
    expect(await detail(bad.submissionId)).toMatchObject({
      state: "needs_attention",
      request_id: null,
      issues: expect.arrayContaining([
        expect.objectContaining({ field: "duration" }),
      ]),
    });
    const open = await listSubmissions(
      sql,
      director,
      submissionQuerySchema.parse({}),
    );
    expect(open.submissions.map((item) => item.id)).toContain(bad.submissionId);
    expect(open.submissions.map((item) => item.id)).not.toContain(
      good.submissionId,
    );
    expect(open.submissions.map((item) => item.id)).not.toContain(retried.id);
  });

  it("creates custom categories, processes bilingual intake and preserves history when deactivated", async () => {
    const before =
      await sql`select id,leave_category_code,status from public.leave_requests order by id`;
    const balances =
      await sql`select * from public.annual_leave_accounts order by employee_id,leave_year`;
    const input = {
      name: "Training Leave",
      color: "#0D9488",
      maxAwayPerDay: 2,
      maxDaysPerRequest: 30,
    };
    const category = await createLeaveCategory(sql, input);
    expect(category).toMatchObject({
      code: "training_leave",
      name: "Training Leave",
      color: "#0d9488",
      isActive: true,
    });
    expect(
      await sql`select id,leave_category_code,status from public.leave_requests order by id`,
    ).toEqual(before);
    await expect(
      createLeaveCategory(sql, { ...input, name: "training leave" }),
    ).rejects.toMatchObject({ code: "CATEGORY_EXISTS" });
    await expect(
      createLeaveCategory(sql, { ...input, name: "Training-Leave" }),
    ).rejects.toMatchObject({ code: "CATEGORY_EXISTS" });
    expect(await listLeaveCategories(sql)).toContainEqual(category);

    const event = {
      sourceId: "dmy-test",
      fields: {
        ...valid,
        requestKind: "Leave",
        leaveCategory: "Training Leave تدريب",
        startDate: "02/12/2026",
        endDate: "02/12/2026",
        startTime: "",
        endTime: "",
        submittedAt: "16/11/2026 18:00:00",
      },
    };
    const receipt = await receiveSubmission(sql, event);
    await processIntakeSubmissions(sql, { id: receipt.submissionId });
    const processed = await detail(receipt.submissionId);
    expect(processed).toMatchObject({ state: "processed", issues: [] });
    const [request] =
      await sql`select leave_category_code,status,assigned_manager_user_id from public.leave_requests where id=${processed.request_id}`;
    expect(request).toMatchObject({
      leave_category_code: category.code,
      status: "pending",
      assigned_manager_user_id: manager.id,
    });
    expect(
      await sql`select * from public.annual_leave_accounts order by employee_id,leave_year`,
    ).toEqual(balances);
    await expect(
      sql`delete from public.leave_categories where code=${category.code}`,
    ).rejects.toMatchObject({ code: "23503" });

    const settings = await getCalendarSettingsPostgres(sql);
    await updateCalendarSettingsPostgres(sql, {
      ...settings,
      categories: settings.categories.map((c) =>
        c.code === category.code ? { ...c, isActive: false } : c,
      ),
    });
    expect(await listLeaveCategories(sql)).toContainEqual({
      ...category,
      isActive: false,
    });
    expect(
      (await getCalendarEventsPostgres(sql, "2026-12-01", "2026-12-03")).find(
        (e) => e.id === processed.request_id,
      ),
    ).toMatchObject({
      categoryCode: category.code,
      categoryName: category.name,
    });
    const blocked = await receiveSubmission(sql, {
      ...event,
      fields: { ...event.fields, submittedAt: "16/11/2026 18:01:00" },
    });
    await processIntakeSubmissions(sql, { id: blocked.submissionId });
    const attention = await detail(blocked.submissionId);
    expect(attention).toMatchObject({
      state: "needs_attention",
      issues: expect.arrayContaining([
        expect.objectContaining({ field: "leaveCategory" }),
      ]),
    });
    await updateCalendarSettingsPostgres(sql, settings);
    expect(
      await actOnSubmission(sql, hr, attention.id, {
        action: "retry",
        version: attention.version,
        note: "Category reactivated",
        confirmEmail: false,
      }),
    ).toMatchObject({ state: "processed" });
    for (const code of ["annual_leave", "excuse"]) {
      await expect(
        updateCalendarSettingsPostgres(sql, {
          ...settings,
          categories: settings.categories.map((c) =>
            c.code === code ? { ...c, isActive: false } : c,
          ),
        }),
      ).rejects.toMatchObject({ code: "PROTECTED_CATEGORY" });
      expect(
        (await listLeaveCategories(sql)).find((c) => c.code === code)?.isActive,
      ).toBe(true);
    }
  });

  it("creates departments with coverage and routing, preserving existing employees, requests and balances", async () => {
    const employees = await sql`select * from public.employees order by id`;
    const memberships =
      await sql`select * from public.employee_department_memberships order by employee_id,department_code`;
    const requests = await sql`select * from public.leave_requests order by id`;
    const balances =
      await sql`select * from public.annual_leave_accounts order by employee_id,leave_year`;
    const input = {
      name: "Quality Assurance",
      color: "#AABBCC",
      maxAwayPerDay: 2,
      warningAt: 1,
    };
    const department = await createDepartment(sql, input);
    expect(department).toMatchObject({
      code: "quality_assurance",
      isActive: true,
      staffCount: 0,
      color: "#aabbcc",
    });
    expect(await sql`select * from public.employees order by id`).toEqual(
      employees,
    );
    expect(
      await sql`select * from public.employee_department_memberships order by employee_id,department_code`,
    ).toEqual(memberships);
    expect(await sql`select * from public.leave_requests order by id`).toEqual(
      requests,
    );
    expect(
      await sql`select * from public.annual_leave_accounts order by employee_id,leave_year`,
    ).toEqual(balances);
    expect(await listEmployeeDepartmentsPostgres(sql)).toContainEqual({
      code: department.code,
      name: department.name,
    });
    const settings = await getCalendarSettingsPostgres(sql);
    expect(settings.departmentLimits).toContainEqual({
      departmentCode: department.code,
      color: "#aabbcc",
      staffCount: 0,
      maxAwayPerDay: 2,
      warningAt: 1,
    });
    const assignment = (
      await listDepartmentManagerSettingsPostgres(sql)
    ).assignments.find((a) => a.departmentCode === department.code)!;
    expect(assignment).toMatchObject({ manager: null, employeeCount: 0 });
    expect(
      await updateDepartmentManagerAssignmentPostgres(
        sql,
        department.code,
        { managerUserId: manager.id, version: assignment.version },
        director.id,
      ),
    ).toMatchObject({
      kind: "ok",
      assignment: { manager: { id: manager.id } },
    });
    expect(await listManagedDepartmentCodesPostgres(sql, manager.id)).toContain(
      department.code,
    );
    expect(
      await listManagedDepartmentCodesPostgres(sql, otherManager.id),
    ).not.toContain(department.code);
    const employee = await createRosterEmployeePostgres(
      sql,
      {
        displayName: "Quality Employee",
        email: "quality@example.test",
        departmentCode: department.code,
        aliases: [],
      },
      director.id,
    );
    expect(employee.departmentCodes).toContain(department.code);
    expect(
      (await getCalendarSettingsPostgres(sql)).departmentLimits.find(
        (d) => d.departmentCode === department.code,
      )?.staffCount,
    ).toBe(1);

    // No explicit department or supervisor: the durable demo intake uses the roster and routing.
    await sql`insert into public.intake_sources (id,name,spreadsheet_id,worksheet_id,source_kind,intake_mode,first_row,next_row) values ('department-test','Department test','synthetic','department','unified','trigger',2,2)`;
    const fields: FormValues = {
      ...valid,
      employeeName: "Quality Employee",
      employeeEmail: "quality@example.test",
      departmentCode: "",
      jobTitle: "Quality Assurance Specialist",
      supervisorEmail: "",
      submittedAt: "11/17/2026 10:00:00",
    };
    for (const requestKind of ["Leave", "Excuse"]) {
      const received = await receiveSubmission(sql, {
        sourceId: "department-test",
        fields: {
          ...fields,
          requestKind,
          leaveCategory: requestKind === "Leave" ? "Annual Leave" : "",
          duration: requestKind === "Leave" ? "" : (valid.duration ?? ""),
          startTime: requestKind === "Leave" ? "" : (valid.startTime ?? ""),
          endTime: requestKind === "Leave" ? "" : (valid.endTime ?? ""),
          startDate: requestKind === "Leave" ? "12/03/2026" : "12/06/2026",
          endDate: requestKind === "Leave" ? "12/05/2026" : "",
        },
      });
      await processIntakeSubmissions(sql, { id: received.submissionId });
      const submission = await detail(received.submissionId);
      expect(submission).toMatchObject({
        state: "processed",
        issues: [],
        assigned_supervisor_id: manager.id,
      });
      const [request] =
        await sql`select employee_id,department_code,assigned_manager_user_id,status from public.leave_requests where id=${submission.request_id}`;
      expect(request).toMatchObject({
        employee_id: employee.id,
        department_code: department.code,
        assigned_manager_user_id: manager.id,
        status: "pending",
      });
      if (requestKind === "Leave") {
        const dates =
          await sql`select leave_date::text,counting_method from public.annual_leave_request_dates where leave_request_id=${submission.request_id} order by leave_date`;
        expect(dates).toEqual([
          { leave_date: "2026-12-03", counting_method: "clinic_workweek" },
          { leave_date: "2026-12-05", counting_method: "clinic_workweek" },
        ]);
      }
      expect(
        (await getCalendarEventsPostgres(sql, "2026-12-01", "2026-12-07")).find(
          (e) => e.id === submission.request_id,
        ),
      ).toMatchObject({
        departmentCode: department.code,
        departmentName: department.name,
      });
    }
    await expect(
      sql`delete from public.departments where code=${department.code}`,
    ).rejects.toBeDefined();
    for (const name of ["quality assurance", "Quality-Assurance"]) {
      await expect(
        createDepartment(sql, { ...input, name }),
      ).rejects.toMatchObject({ code: "DEPARTMENT_EXISTS" });
    }
  });

  it("rolls back incomplete department creation and enforces concurrency limits", async () => {
    const input = {
      name: "Atomic Department",
      color: "#475569",
      maxAwayPerDay: 2,
      warningAt: 1,
    };
    // Reproduce an older deployment without the routing trigger, in the isolated test DB.
    await sql`alter table public.departments disable trigger departments_create_manager_assignment`;
    try {
      await expect(createDepartment(sql, input)).rejects.toThrow(
        "Department routing is not configured",
      );
      expect(
        await sql`select code from public.departments where code='atomic_department'`,
      ).toHaveLength(0);
      expect(
        await sql`select department_code from public.department_limits where department_code='atomic_department'`,
      ).toHaveLength(0);
    } finally {
      await sql`alter table public.departments enable trigger departments_create_manager_assignment`;
    }
    // Name equality is checked even when an existing row has a different historical code.
    await sql`insert into public.departments (code,name,is_active) values ('historic_team','Historical Team',false)`;
    await expect(
      createDepartment(sql, { ...input, name: "historical team" }),
    ).rejects.toMatchObject({ code: "DEPARTMENT_EXISTS" });
    const duplicate = await Promise.allSettled([
      createDepartment(sql, input),
      createDepartment(sql, input),
    ]);
    expect(duplicate.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(duplicate.find((r) => r.status === "rejected")).toMatchObject({
      reason: { code: "DEPARTMENT_EXISTS" },
    });
    const total = (await listDepartments(sql)).length;
    await sql`insert into public.departments (code,name) select 'capacity_' || n, 'Capacity ' || n from generate_series(${total},98) n`;
    const last = await Promise.allSettled([
      createDepartment(sql, { ...input, name: "Last Department A" }),
      createDepartment(sql, { ...input, name: "Last Department B" }),
    ]);
    expect(last.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(last.find((r) => r.status === "rejected")).toMatchObject({
      reason: { code: "DEPARTMENT_LIMIT" },
    });
    expect(await listDepartments(sql)).toHaveLength(100);
  });

  it("enforces category uniqueness and the catalog limit under concurrent creation", async () => {
    const input = {
      name: "Workshop Leave",
      color: "#0d9488",
      maxAwayPerDay: 2,
      maxDaysPerRequest: 30,
    };
    const duplicates = await Promise.allSettled([
      createLeaveCategory(sql, input),
      createLeaveCategory(sql, input),
    ]);
    expect(duplicates.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(duplicates.find((r) => r.status === "rejected")).toMatchObject({
      reason: { code: "CATEGORY_EXISTS" },
    });
    while ((await listLeaveCategories(sql)).length < 49) {
      const count = (await listLeaveCategories(sql)).length;
      await createLeaveCategory(sql, {
        ...input,
        name: `Capacity Test ${count}`,
      });
    }
    const last = await Promise.allSettled([
      createLeaveCategory(sql, { ...input, name: "Last Category A" }),
      createLeaveCategory(sql, { ...input, name: "Last Category B" }),
    ]);
    expect(last.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(last.find((r) => r.status === "rejected")).toMatchObject({
      reason: { code: "CATEGORY_LIMIT" },
    });
    expect(await listLeaveCategories(sql)).toHaveLength(50);
  });
});
