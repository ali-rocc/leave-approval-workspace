import fs from "node:fs";
import path from "node:path";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as queueTools from "@/lib/config/request-queue-tools";
import { changeRequestReviewGroup } from "@/lib/database/request-review-repository";
import { requestListQuerySchema } from "@/lib/domain/approval";

import {
  getApprovalRequestDetailPostgres,
  getWorkflowSettingsPostgres,
  listApprovalRequestsPostgres,
  performApprovalActionPostgres,
  updateLeaveRequestDatesPostgres,
  updateWorkflowSettingsPostgres,
} from "@/lib/database/postgres-approval-repository";
import {
  authenticateUserPostgres,
  changeOwnPasswordPostgres,
  createLocalUserPostgres,
  updateLocalUserPostgres,
} from "@/lib/database/postgres-auth-repository";
import { getCalendarEventsPostgres } from "@/lib/database/postgres-calendar-repository";
import {
  confirmAccountEmailChange,
  requestAccountEmailChange,
} from "@/lib/database/email-change-repository";
import {
  archiveRosterEmployeePostgres,
  createRosterEmployeePostgres,
  updateRosterEmployeePostgres,
} from "@/lib/database/postgres-employee-repository";
import { storeLeaveRequestPostgres } from "@/lib/database/postgres-leave-request-repository";
import type { PostgresClient } from "@/lib/database/postgres";
import type { ApprovalActor } from "@/lib/domain/approval";
import { excuseRequestSubmissionSchema } from "@/lib/domain/excuse-request";
import { leaveRequestSubmissionSchema } from "@/lib/domain/leave-request";

const smokeDatabaseUrl = process.env.SUPABASE_SMOKE_DATABASE_URL?.trim();
const describeWithLocalPostgres = smokeDatabaseUrl ? describe : describe.skip;

let sql: PostgresClient;

function actor(user: {
  displayName: string;
  email: string;
  id: string;
  role: ApprovalActor["role"];
}): ApprovalActor {
  return user;
}

describeWithLocalPostgres.sequential(
  "Supabase/Postgres runtime lifecycle",
  () => {
    beforeAll(async () => {
      const databaseUrl = new URL(smokeDatabaseUrl!);
      if (
        !["127.0.0.1", "localhost", "::1"].includes(databaseUrl.hostname) ||
        databaseUrl.pathname !== "/leave_smoke"
      ) {
        throw new Error(
          "SUPABASE_SMOKE_DATABASE_URL must target a local leave_smoke database",
        );
      }

      sql = postgres(smokeDatabaseUrl!, {
        connect_timeout: 10,
        max: 1,
        prepare: false,
      });
      await sql.unsafe(
        "drop schema if exists public cascade; create schema public",
      );
      await sql.unsafe(`
        do $$
        begin
          if not exists (select 1 from pg_roles where rolname = 'anon') then
            create role anon nologin;
          end if;
          if not exists (select 1 from pg_roles where rolname = 'authenticated') then
            create role authenticated nologin;
          end if;
          if not exists (select 1 from pg_roles where rolname = 'service_role') then
            create role service_role nologin;
          end if;
        end
        $$;
      `);

      const migrationsDirectory = path.resolve(
        process.cwd(),
        "supabase/migrations",
      );
      for (const fileName of fs
        .readdirSync(migrationsDirectory)
        .filter((name) => name.endsWith(".sql"))
        .sort()) {
        await sql.unsafe(
          fs.readFileSync(path.join(migrationsDirectory, fileName), "utf8"),
        );
      }
    }, 30_000);

    afterAll(async () => {
      await sql?.end({ timeout: 5 });
    });

    it("persists accounts, three-stage email approvals, and doctor schedules", async () => {
      const directorPassword = "Director test password 1!";
      const managerPassword = "Manager test password 1!";
      const director = await createLocalUserPostgres(sql, {
        displayName: "Sample Director",
        email: "director@example.test",
        password: directorPassword,
        role: "director",
      });
      const manager = await createLocalUserPostgres(sql, {
        displayName: "Sample Manager",
        email: "manager@example.test",
        password: managerPassword,
        role: "manager",
      });
      const hrManager = await createLocalUserPostgres(sql, {
        displayName: "Sample HR Manager",
        email: "hr.manager@example.test",
        password: "HR manager test password 1!",
        role: "hr_manager",
      });
      await expect(
        updateLocalUserPostgres(sql, director.id, { role: "manager" }),
      ).rejects.toMatchObject({ code: "last_active_director" });
      const secondDirector = await createLocalUserPostgres(sql, {
        displayName: "Sample Director Two",
        email: "director.two@example.test",
        password: "Second director test password 1!",
        role: "director",
      });

      const addedDoctor = await createRosterEmployeePostgres(
        sql,
        {
          aliases: ["Doctor India"],
          departmentCode: "doctors",
          displayName: "Dr. Sample India",
          email: "doctor.india@example.test",
          specialty: "General Dentistry",
        },
        director.id,
      );
      expect(addedDoctor).toMatchObject({
        displayName: "Dr. Sample India",
        isActive: true,
      });
      expect(addedDoctor.doctorCode).toBeTruthy();
      const archivedDoctor = await archiveRosterEmployeePostgres(
        sql,
        addedDoctor.id,
        addedDoctor.version,
        director.id,
      );
      expect(archivedDoctor.isActive).toBe(false);
      const restoredDoctor = await updateRosterEmployeePostgres(
        sql,
        archivedDoctor.id,
        { isActive: true, version: archivedDoctor.version },
        director.id,
      );
      expect(restoredDoctor.isActive).toBe(true);
      const emailUpdatedDoctor = await updateRosterEmployeePostgres(
        sql,
        restoredDoctor.id,
        {
          email: "  DOCTOR.INDIA.NEW@EXAMPLE.TEST  ",
          version: restoredDoctor.version,
        },
        director.id,
      );
      expect(emailUpdatedDoctor).toMatchObject({
        email: "doctor.india.new@example.test",
        version: restoredDoctor.version + 1,
      });
      await expect(
        sql<Array<{ action: string }>>`
          select action
          from public.employee_roster_actions
          where employee_id = ${addedDoctor.id}
          order by created_at, id
        `,
      ).resolves.toEqual([
        { action: "create" },
        { action: "archive" },
        { action: "restore" },
        { action: "update" },
      ]);

      const signedIn = await authenticateUserPostgres(
        sql,
        director.email,
        directorPassword,
      );
      expect(signedIn.kind).toBe("authenticated");
      if (signedIn.kind !== "authenticated") return;
      expect(signedIn.session.user.mustChangePassword).toBe(true);
      const passwordChanged = await changeOwnPasswordPostgres(
        sql,
        director.id,
        directorPassword,
        "Director changed password 2!",
      );
      expect(passwordChanged.kind).toBe("changed");

      await updateWorkflowSettingsPostgres(sql, actor(director), {
        approvalMode: "supervisor_then_director",
      });

      const submission = leaveRequestSubmissionSchema.parse({
        departmentCode: "doctors",
        documentUrl: null,
        employeeEmail: "doctor.request@example.test",
        employeeName: "Doctor Alfa",
        endDate: "2026-07-30",
        endTime: null,
        externalRequestId: "google-forms:postgres-smoke-1",
        leaveCategory: "Sick Leave",
        leaveType: "full_day",
        notes: "Synthetic integration test",
        reason: "Synthetic test request",
        source: "google_forms",
        startDate: "2026-07-25",
        startTime: null,
        submittedAt: "2026-07-25T09:00:00.000Z",
        supervisorEmail: manager.email,
      });
      const stored = await storeLeaveRequestPostgres(sql, submission);
      expect(stored.kind).toBe("created");
      if (stored.kind !== "created") return;

      const [storedRow] = await sql<
        Array<{
          approval_mode: string;
          assigned_manager_user_id: string | null;
          employee_id: string | null;
        }>
      >`
          select approval_mode, assigned_manager_user_id, employee_id
          from public.leave_requests where id = ${stored.request.id}
        `;
      expect(storedRow).toEqual({
        approval_mode: "supervisor_then_director",
        assigned_manager_user_id: manager.id,
        employee_id: "doctor:sample_alpha",
      });

      const initialOutbox = await sql<
        Array<{ event_type: string; recipient_email: string }>
      >`
          select event_type, recipient_email from public.notification_outbox
          where leave_request_id = ${stored.request.id}
          order by recipient_email
        `;
      expect(initialOutbox).toHaveLength(4);
      expect(initialOutbox).toEqual(
        expect.arrayContaining([
          {
            event_type: "employee_receipt",
            recipient_email: submission.employeeEmail,
          },
          {
            event_type: "director_submission_notice",
            recipient_email: director.email,
          },
          {
            event_type: "director_submission_notice",
            recipient_email: secondDirector.email,
          },
          {
            event_type: "manager_review",
            recipient_email: manager.email,
          },
        ]),
      );

      const replayedSubmission = await storeLeaveRequestPostgres(
        sql,
        submission,
      );
      expect(replayedSubmission.kind).toBe("replay");
      const conflictingSubmission = await storeLeaveRequestPostgres(sql, {
        ...submission,
        reason: "A different payload for the same external request ID",
      });
      expect(conflictingSubmission.kind).toBe("conflict");
      const [receiptCountRow] = await sql<Array<{ receipt_count: number }>>`
          select count(*)::integer as receipt_count
          from public.notification_outbox
          where leave_request_id = ${stored.request.id}
            and event_type = 'employee_receipt'
        `;
      expect(receiptCountRow?.receipt_count).toBe(1);

      await expect(
        updateWorkflowSettingsPostgres(sql, actor(director), {
          approvalMode: "manager_one_step",
        }),
      ).rejects.toMatchObject({ code: "23514" });
      expect(await getWorkflowSettingsPostgres(sql)).toMatchObject({
        approvalMode: "supervisor_then_director",
        updatedBy: { id: director.id },
      });
      const managerDetail = await getApprovalRequestDetailPostgres(
        sql,
        actor(manager),
        stored.request.id,
      );
      expect(managerDetail.kind).toBe("ok");
      if (managerDetail.kind !== "ok") return;
      expect(managerDetail.request).toMatchObject({
        approvalMode: "supervisor_then_director",
        decisionState: "awaiting_supervisor",
        workflowStage: "supervisor_review",
      });

      const managerDecision = await performApprovalActionPostgres(
        sql,
        actor(manager),
        stored.request.id,
        {
          action: "approve",
          coverageConfirmed: true,
          version: managerDetail.request.version,
        },
      );
      expect(managerDecision.kind).toBe("ok");
      if (managerDecision.kind !== "ok") return;
      expect(managerDecision.request).toMatchObject({
        decisionState: "supervisor_approved",
        status: "pending",
        workflowStage: "hr_review",
      });

      const claimedAfterSupervisor = await sql<
        Array<{
          event_type: string;
          recipient_email: string;
          request_kind: string;
        }>
      >`
          select event_type, recipient_email, request_kind
          from public.claim_email_notification_jobs(10, 'vitest', 300)
        `;
      expect(claimedAfterSupervisor).toContainEqual({
        event_type: "hr_review",
        recipient_email: hrManager.email,
        request_kind: "leave",
      });
      expect(claimedAfterSupervisor).toContainEqual({
        event_type: "employee_receipt",
        recipient_email: submission.employeeEmail,
        request_kind: "leave",
      });
      expect(claimedAfterSupervisor).not.toContainEqual(
        expect.objectContaining({
          event_type: "manager_review",
          recipient_email: manager.email,
        }),
      );
      expect(claimedAfterSupervisor).not.toContainEqual(
        expect.objectContaining({
          event_type: "director_submission_notice",
          recipient_email: director.email,
        }),
      );
      expect(claimedAfterSupervisor).not.toContainEqual(
        expect.objectContaining({ event_type: "director_review" }),
      );

      const earlyDirectorDecision = await performApprovalActionPostgres(
        sql,
        actor(director),
        stored.request.id,
        { action: "approve", version: managerDecision.request.version },
      );
      expect(earlyDirectorDecision.kind).toBe("forbidden");

      const hrDetail = await getApprovalRequestDetailPostgres(
        sql,
        actor(hrManager),
        stored.request.id,
      );
      expect(hrDetail.kind).toBe("ok");
      if (hrDetail.kind !== "ok") return;
      expect(hrDetail.request).toMatchObject({
        allowedActions: ["approve", "reject"],
        decisionState: "supervisor_approved",
        workflowStage: "hr_review",
      });
      const hrDecision = await performApprovalActionPostgres(
        sql,
        actor(hrManager),
        stored.request.id,
        {
          action: "approve",
          balanceVerified: true,
          version: hrDetail.request.version,
        },
      );
      expect(hrDecision.kind).toBe("ok");
      if (hrDecision.kind !== "ok") return;
      expect(hrDecision.request).toMatchObject({
        decisionState: "hr_approved",
        status: "pending",
        workflowStage: "director_review",
      });
      const reviewEvidence = await sql<
        Array<{
          balance_verified: boolean | null;
          coverage_confirmed: boolean | null;
          stage: string;
        }>
      >`
          select stage, coverage_confirmed, balance_verified
          from public.approval_actions
          where leave_request_id = ${stored.request.id}
          order by created_at, id
        `;
      expect(reviewEvidence).toEqual([
        {
          balance_verified: null,
          coverage_confirmed: true,
          stage: "supervisor_review",
        },
        {
          balance_verified: true,
          coverage_confirmed: null,
          stage: "hr_review",
        },
      ]);

      const claimedAfterHr = await sql<
        Array<{
          event_type: string;
          recipient_email: string;
          request_kind: string;
        }>
      >`
          select event_type, recipient_email, request_kind
          from public.claim_email_notification_jobs(10, 'vitest-hr', 300)
        `;
      expect(claimedAfterHr).toContainEqual({
        event_type: "director_review",
        recipient_email: director.email,
        request_kind: "leave",
      });
      expect(claimedAfterHr).toContainEqual({
        event_type: "director_review",
        recipient_email: secondDirector.email,
        request_kind: "leave",
      });
      expect(claimedAfterHr).not.toContainEqual(
        expect.objectContaining({ event_type: "hr_review" }),
      );

      const directorDetail = await getApprovalRequestDetailPostgres(
        sql,
        actor(director),
        stored.request.id,
      );
      expect(directorDetail.kind).toBe("ok");
      if (directorDetail.kind !== "ok") return;
      const directorDecision = await performApprovalActionPostgres(
        sql,
        actor(director),
        stored.request.id,
        { action: "approve", version: directorDetail.request.version },
      );
      expect(directorDecision.kind).toBe("ok");
      if (directorDecision.kind !== "ok") return;
      expect(directorDecision.request).toMatchObject({
        decisionState: "director_approved",
        status: "approved",
        workflowStage: "complete",
      });
      const finalDecisionJobs = await sql<
        Array<{
          decision_reason: string | null;
          event_type: string;
          is_current: boolean;
          recipient_email: string;
        }>
      >`
          select job.event_type, job.recipient_email,
            action.note as decision_reason,
            public.notification_is_current(job) as is_current
          from public.notification_outbox job
          join public.approval_actions action
            on action.id = job.approval_action_id
          where job.leave_request_id = ${stored.request.id}
            and job.event_type in (
              'employee_approved', 'employee_rejected', 'employee_cancelled'
            )
        `;
      expect(finalDecisionJobs).toEqual([
        {
          decision_reason: null,
          event_type: "employee_approved",
          is_current: true,
          recipient_email: submission.employeeEmail,
        },
      ]);
      const [receiptCurrentness] = await sql<Array<{ is_current: boolean }>>`
          select public.notification_is_current(job) as is_current
          from public.notification_outbox job
          where job.leave_request_id = ${stored.request.id}
            and job.event_type = 'employee_receipt'
        `;
      expect(receiptCurrentness?.is_current).toBe(true);

      const calendar = await getCalendarEventsPostgres(
        sql,
        "2026-07-25",
        "2026-07-30",
      );
      const event = calendar.find((item) => item.id === stored.request.id);
      expect(event).toMatchObject({
        decisionState: "director_approved",
        employeeName: "Dr. Sample Alpha",
        scheduleDoctorCode: "sample_alpha",
        scheduleStatus: "linked",
        status: "approved",
      });
      expect(
        event?.scheduledShifts.every(
          (shift) => new Date(`${shift.date}T00:00:00Z`).getUTCDay() !== 5,
        ),
      ).toBe(true);

      const directManagerSubmission = leaveRequestSubmissionSchema.parse({
        ...submission,
        externalRequestId: "google-forms:postgres-smoke-direct-manager",
        submittedAt: "2026-07-25T10:00:00.000Z",
      });
      const storedDirectManager = await storeLeaveRequestPostgres(
        sql,
        directManagerSubmission,
      );
      expect(storedDirectManager.kind).toBe("created");
      if (storedDirectManager.kind !== "created") return;
      const directManagerOutbox = await sql<
        Array<{ event_type: string; recipient_email: string }>
      >`
          select event_type, recipient_email
          from public.notification_outbox
          where leave_request_id = ${storedDirectManager.request.id}
          order by recipient_email
        `;
      expect(directManagerOutbox).toHaveLength(4);
      expect(directManagerOutbox).toEqual(
        expect.arrayContaining([
          {
            event_type: "employee_receipt",
            recipient_email: directManagerSubmission.employeeEmail,
          },
          {
            event_type: "director_submission_notice",
            recipient_email: director.email,
          },
          {
            event_type: "director_submission_notice",
            recipient_email: secondDirector.email,
          },
          { event_type: "manager_review", recipient_email: manager.email },
        ]),
      );

      const directDirectorSubmission = leaveRequestSubmissionSchema.parse({
        ...submission,
        externalRequestId: "google-forms:postgres-smoke-direct-director",
        submittedAt: "2026-07-25T11:00:00.000Z",
        supervisorEmail: director.email,
      });
      const storedDirectDirector = await storeLeaveRequestPostgres(
        sql,
        directDirectorSubmission,
      );
      expect(storedDirectDirector.kind).toBe("created");
      if (storedDirectDirector.kind !== "created") return;
      const directDirectorOutbox = await sql<
        Array<{
          event_type: string;
          recipient_email: string;
          recipient_user_id: string | null;
        }>
      >`
          select event_type, recipient_email, recipient_user_id
          from public.notification_outbox
          where leave_request_id = ${storedDirectDirector.request.id}
          order by recipient_email
        `;
      expect(directDirectorOutbox).toHaveLength(3);
      expect(directDirectorOutbox).toEqual(
        expect.arrayContaining([
          {
            event_type: "employee_receipt",
            recipient_email: directDirectorSubmission.employeeEmail,
            recipient_user_id: null,
          },
          {
            event_type: "unassigned_request",
            recipient_email: director.email,
            recipient_user_id: director.id,
          },
          {
            event_type: "unassigned_request",
            recipient_email: secondDirector.email,
            recipient_user_id: secondDirector.id,
          },
        ]),
      );

      const excuseSubmission = excuseRequestSubmissionSchema.parse({
        departmentCode: "doctors",
        employeeEmail: "doctor.request@example.test",
        employeeName: "Doctor Alfa",
        endDate: "2026-08-04",
        endTime: "10:00",
        externalRequestId: "google-forms-excuse:postgres-smoke-receipt",
        leaveCategory: "Excuse",
        leaveType: "excuse_60_minutes",
        notes: "",
        reason: "Synthetic excuse test request",
        replacementAvailability: "yes",
        requestKind: "excuse",
        source: "google_forms_excuse",
        startDate: "2026-08-04",
        startTime: "09:00",
        submittedAt: "2026-07-25T12:00:00.000Z",
        supervisorEmail: manager.email,
      });
      const storedExcuse = await storeLeaveRequestPostgres(
        sql,
        excuseSubmission,
      );
      expect(storedExcuse.kind).toBe("created");
      if (storedExcuse.kind !== "created") return;
      const excuseReceipts = await sql<
        Array<{
          event_key: string;
          event_type: string;
          recipient_email: string;
          recipient_user_id: string | null;
        }>
      >`
          select event_key, event_type, recipient_email, recipient_user_id
          from public.notification_outbox
          where leave_request_id = ${storedExcuse.request.id}
            and event_type = 'employee_receipt'
        `;
      expect(excuseReceipts).toEqual([
        {
          event_key: `receipt:${storedExcuse.request.id}`,
          event_type: "employee_receipt",
          recipient_email: excuseSubmission.employeeEmail,
          recipient_user_id: null,
        },
      ]);
      const claimedExcuseBatch = await sql<
        Array<{
          event_type: string;
          leave_request_id: string;
          request_kind: string;
        }>
      >`
          select event_type, leave_request_id, request_kind
          from public.claim_email_notification_jobs(25, 'vitest-excuse', 300)
        `;
      expect(claimedExcuseBatch).toContainEqual({
        event_type: "employee_receipt",
        leave_request_id: storedExcuse.request.id,
        request_kind: "excuse",
      });
    }, 45_000);

    it("keeps deferred requests pending, audited and outside approval until manually restored", async () => {
      const gate = vi
        .spyOn(queueTools, "isRequestQueueToolsEnabled")
        .mockReturnValue(true);
      try {
        const director = await createLocalUserPostgres(sql, {
          displayName: "Queue test director",
          email: "queue.director@example.test",
          password: "Queue test password 1!",
          role: "director",
        });
        const manager = await createLocalUserPostgres(sql, {
          displayName: "Queue test supervisor",
          email: "queue.manager@example.test",
          password: "Queue test password 1!",
          role: "manager",
        });
        const hr = await createLocalUserPostgres(sql, {
          displayName: "Queue test HR",
          email: "queue.hr@example.test",
          password: "Queue test password 1!",
          role: "hr_manager",
        });
        const stored = await storeLeaveRequestPostgres(
          sql,
          leaveRequestSubmissionSchema.parse({
            departmentCode: "reception",
            employeeEmail: "queue.applicant@example.test",
            startTime: null,
            endTime: null,
            employeeName: "Queue test applicant",
            endDate: "2027-03-15",
            startDate: "2027-03-15",
            externalRequestId: "queue-test-1",
            leaveCategory: "Sick Leave",
            leaveType: "full_day",
            notes: "Synthetic test",
            reason: "Synthetic test",
            source: "google_forms",
            submittedAt: "2026-11-17T09:00:00.000Z",
            supervisorEmail: manager.email,
          }),
        );
        expect(stored.kind).toBe("created");
        if (stored.kind !== "created")
          throw new Error("Fixture was not created");
        const id = stored.request.id;
        const query = (view: "all" | "action_needed" | "review_later") =>
          requestListQuerySchema.parse({
            view,
            employee: "Queue test applicant",
            category: "sick_leave",
            from: "2027-03-01",
            to: "2027-03-31",
          });
        const [before] =
          await sql`select status, approval_cycle, start_date, end_date from public.leave_requests where id=${id}`;
        const [outboxBefore] =
          await sql`select count(*)::int as count from public.notification_outbox where leave_request_id=${id}`;
        expect(
          await changeRequestReviewGroup(sql, actor(manager), id, {
            action: "review_later",
            version: 1,
            note: "",
          }),
        ).toEqual({ kind: "forbidden" });
        expect(
          await changeRequestReviewGroup(sql, actor(director), id, {
            action: "review_later",
            version: 1,
            note: "Review in March",
          }),
        ).toEqual({ kind: "ok", version: 2 });
        expect(
          await performApprovalActionPostgres(sql, actor(manager), id, {
            action: "approve",
            version: 1,
            coverageConfirmed: true,
          }),
        ).toEqual({ kind: "conflict" });
        expect(
          await performApprovalActionPostgres(sql, actor(manager), id, {
            action: "approve",
            version: 2,
            coverageConfirmed: true,
          }),
        ).toMatchObject({ kind: "invalid" });
        for (const view of ["all", "action_needed"] as const)
          expect(
            await listApprovalRequestsPostgres(
              sql,
              actor(manager),
              query(view),
            ),
          ).toMatchObject({ kind: "ok", total: 0 });
        expect(
          await listApprovalRequestsPostgres(
            sql,
            actor(director),
            query("review_later"),
          ),
        ).toMatchObject({
          kind: "ok",
          total: 1,
          requests: [
            { id, status: "pending", reviewLater: { note: "Review in March" } },
          ],
        });
        expect(
          (
            await sql`select status, approval_cycle, start_date, end_date from public.leave_requests where id=${id}`
          )[0],
        ).toEqual(before);
        expect(
          (
            await sql`select count(*)::int as count from public.notification_outbox where leave_request_id=${id}`
          )[0],
        ).toEqual(outboxBefore);
        expect(
          await changeRequestReviewGroup(sql, actor(director), id, {
            action: "restore_review",
            version: 1,
            note: "",
          }),
        ).toEqual({ kind: "conflict" });
        expect(
          await changeRequestReviewGroup(sql, actor(director), id, {
            action: "restore_review",
            version: 2,
            note: "Ready",
          }),
        ).toEqual({ kind: "ok", version: 3 });
        expect(
          await listApprovalRequestsPostgres(
            sql,
            actor(manager),
            query("action_needed"),
          ),
        ).toMatchObject({ kind: "ok", total: 1 });
        expect(
          await performApprovalActionPostgres(sql, actor(director), id, {
            action: "approve",
            version: 3,
          }),
        ).toEqual({ kind: "forbidden" });
        expect(
          await performApprovalActionPostgres(sql, actor(manager), id, {
            action: "approve",
            version: 3,
          }),
        ).toMatchObject({ kind: "invalid" });
        expect(
          await performApprovalActionPostgres(sql, actor(manager), id, {
            action: "approve",
            version: 3,
            coverageConfirmed: true,
          }),
        ).toMatchObject({
          kind: "ok",
          request: { version: 4, status: "pending" },
        });
        expect(
          await performApprovalActionPostgres(sql, actor(hr), id, {
            action: "approve",
            version: 4,
            balanceVerified: true,
          }),
        ).toMatchObject({
          kind: "ok",
          request: { version: 5, status: "pending" },
        });
        expect(
          await changeRequestReviewGroup(sql, actor(director), id, {
            action: "review_later",
            version: 5,
            note: "Final review later",
          }),
        ).toEqual({ kind: "ok", version: 6 });
        expect(
          await performApprovalActionPostgres(sql, actor(director), id, {
            action: "approve",
            version: 6,
          }),
        ).toMatchObject({ kind: "invalid" });
        expect(
          await changeRequestReviewGroup(sql, actor(director), id, {
            action: "restore_review",
            version: 6,
            note: "",
          }),
        ).toEqual({ kind: "ok", version: 7 });
        const approved = await performApprovalActionPostgres(
          sql,
          actor(director),
          id,
          { action: "approve", version: 7 },
        );
        expect(approved).toMatchObject({
          kind: "ok",
          request: { status: "approved", version: 8, reviewLater: null },
        });
        if (approved.kind !== "ok") throw new Error("Approval failed");
        expect(
          approved.request.audit.filter(
            (event) => event.kind === "review_queue",
          ),
        ).toHaveLength(4);
        await expect(
          sql`update public.request_review_events set note='rewrite' where request_id=${id}`,
        ).rejects.toThrow("immutable");
        expect(
          await changeRequestReviewGroup(sql, actor(director), id, {
            action: "review_later",
            version: 8,
            note: "",
          }),
        ).toMatchObject({ kind: "invalid" });
        expect(
          await performApprovalActionPostgres(sql, actor(director), id, {
            action: "cancel",
            version: 8,
            note: "Test cycle",
          }),
        ).toMatchObject({ kind: "ok", request: { version: 9 } });
        expect(
          await performApprovalActionPostgres(sql, actor(director), id, {
            action: "reopen",
            version: 9,
            note: "Test revised dates",
          }),
        ).toMatchObject({ kind: "ok", request: { version: 10 } });
        expect(
          await changeRequestReviewGroup(sql, actor(director), id, {
            action: "review_later",
            version: 10,
            note: "Keep deferred",
          }),
        ).toEqual({ kind: "ok", version: 11 });
        expect(
          await updateLeaveRequestDatesPostgres(sql, actor(director), id, {
            startDate: "2027-03-16",
            endDate: "2027-03-16",
            version: 11,
            note: "New dates while deferred",
          }),
        ).toMatchObject({
          kind: "ok",
          request: {
            version: 12,
            approvalCycle: 3,
            reviewLater: { note: "Keep deferred" },
          },
        });
        expect(
          await listApprovalRequestsPostgres(
            sql,
            actor(director),
            query("review_later"),
          ),
        ).toMatchObject({ kind: "ok", total: 1 });
        expect(
          await changeRequestReviewGroup(sql, actor(director), id, {
            action: "restore_review",
            version: 12,
            note: "Ready",
          }),
        ).toEqual({ kind: "ok", version: 13 });
        gate.mockReturnValue(false);
        expect(
          await changeRequestReviewGroup(sql, actor(director), id, {
            action: "review_later",
            version: 8,
            note: "",
          }),
        ).toEqual({ kind: "forbidden" });
      } finally {
        gate.mockRestore();
      }
    }, 30_000);

    it("keeps account email changes disabled", async () => {
      await expect(
        requestAccountEmailChange(sql, {
          userId: "disabled",
          currentPassword: "unused",
          newEmail: "new@example.test",
          notificationSecret: "unused",
        }),
      ).rejects.toThrow("disabled");
      await expect(
        confirmAccountEmailChange(sql, "disabled", "A".repeat(43)),
      ).rejects.toThrow("disabled");
    });
  },
);
