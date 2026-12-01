import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, it, expect, vi } from "vitest";
import * as gate from "@/lib/config/service-leave";
import {
  changeServiceLeave,
  serviceDetail,
  servicePeriods,
  serviceProfile,
} from "./service-leave-repository";
import { createLocalUserPostgres } from "./postgres-auth-repository";
import { createRosterEmployeePostgres } from "./postgres-employee-repository";
import { storeLeaveRequestPostgres } from "./postgres-leave-request-repository";
import {
  getApprovalRequestDetailPostgres,
  performApprovalActionPostgres,
  updateLeaveRequestDatesPostgres,
  listApprovalRequestsPostgres,
} from "./postgres-approval-repository";
import { leaveRequestSubmissionSchema } from "@/lib/domain/leave-request";
import { requestListQuerySchema } from "@/lib/domain/approval";
import {
  addDays,
  anniversary,
  type ServiceSetup,
} from "@/lib/domain/service-leave";
import type { PostgresClient } from "./postgres";
import type { AuthUser } from "@/lib/domain/auth";
const url = process.env.SERVICE_LEAVE_TEST_DATABASE_URL;
let sql: PostgresClient, director: AuthUser, manager: AuthUser, hr: AuthUser;
const suite = url ? describe : describe.skip;
const defaults: ServiceSetup = {
  commencement: "2030-01-01",
  contractStart: "2030-01-01",
  contractYears: 2,
  entitlement: 21,
  openingRemaining: [21, 21],
  employeeType: "new",
  probationEnd: "2030-06-30",
  probationAllowance: 5,
  probationUsed: 0,
  note: "Verified synthetic opening balances",
};
async function employee() {
  const key = randomUUID();
  return createRosterEmployeePostgres(
    sql,
    {
      displayName: `Test ${key}`,
      email: `${key}@example.test`,
      departmentCode: "reception",
      aliases: [],
    },
    director.id,
  );
}
async function setup(id: string, overrides: Partial<ServiceSetup> = {}) {
  const spec = { ...defaults, ...overrides };
  const result = await changeServiceLeave(sql, id, hr, {
    action: "preview",
    setup: spec,
  });
  expect(await serviceProfile(sql, id)).toBeNull();
  const preview = (result as { preview: { token: string } }).preview;
  await changeServiceLeave(sql, id, hr, {
    action: "activate",
    setup: { ...spec, previewToken: preview.token },
  });
}
async function request(
  e: { id: string; displayName: string; email: string | null },
  start: string,
  end = start,
) {
  const result = await storeLeaveRequestPostgres(
    sql,
    leaveRequestSubmissionSchema.parse({
      externalRequestId: randomUUID(),
      employeeName: e.displayName,
      employeeEmail: e.email,
      departmentCode: "reception",
      leaveType: "full_day",
      leaveCategory: "Annual Leave",
      startDate: start,
      endDate: end,
      startTime: null,
      endTime: null,
      reason: "Synthetic service leave",
      notes: "",
      source: "google_forms",
      submittedAt: "2026-11-22T09:00:00Z",
      supervisorEmail: manager.email,
    }),
  );
  if (result.kind !== "created") throw new Error(JSON.stringify(result));
  return result.request.id;
}
async function detail(id: string) {
  const d = await getApprovalRequestDetailPostgres(sql, director, id);
  if (d.kind !== "ok") throw new Error(d.kind);
  return d.request;
}
async function approveToDirector(id: string) {
  expect(
    (
      await performApprovalActionPostgres(sql, manager, id, {
        action: "approve",
        version: (await detail(id)).version,
        coverageConfirmed: true,
      })
    ).kind,
  ).toBe("ok");
  return performApprovalActionPostgres(sql, hr, id, {
    action: "approve",
    version: (await detail(id)).version,
    balanceVerified: true,
  });
}
async function approve(id: string) {
  const hrResult = await approveToDirector(id);
  if (hrResult.kind !== "ok") return hrResult;
  return performApprovalActionPostgres(sql, director, id, {
    action: "approve",
    version: (await detail(id)).version,
  });
}
suite.sequential("service leave on isolated Postgres", () => {
  beforeAll(async () => {
    const parsed = new URL(url!);
    if (
      !["localhost", "127.0.0.1"].includes(parsed.hostname) ||
      parsed.pathname !== "/service_leave_smoke"
    )
      throw new Error("Disposable local database required");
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
    vi.spyOn(gate, "isServiceLeaveEnabled").mockReturnValue(true);
    const user = (role: AuthUser["role"]) =>
      createLocalUserPostgres(sql, {
        role,
        displayName: role,
        email: `${role}@example.test`,
        password: "Synthetic password 123!",
      });
    director = await user("director");
    manager = await user("manager");
    hr = await user("hr_manager");
  }, 30000);
  afterAll(async () => {
    vi.restoreAllMocks();
    await sql?.end();
  });
  it("requires a matching preview and HR authority", async () => {
    const e = await employee();
    await expect(
      changeServiceLeave(sql, e.id, manager, {
        action: "preview",
        setup: defaults,
      }),
    ).rejects.toThrow("Access denied");
    await expect(
      changeServiceLeave(sql, e.id, hr, {
        action: "activate",
        setup: defaults,
      }),
    ).rejects.toThrow("Preview");
    const p = (await changeServiceLeave(sql, e.id, hr, {
      action: "preview",
      setup: defaults,
    })) as { preview: { token: string } };
    await expect(
      changeServiceLeave(sql, e.id, hr, {
        action: "activate",
        setup: {
          ...defaults,
          openingRemaining: [20, 21],
          previewToken: p.preview.token,
        },
      }),
    ).rejects.toThrow("Preview");
    expect(await serviceProfile(sql, e.id)).toBeNull();
  });
  it("enforces cumulative probation use, supports editing the cap, and refunds cancellations", async () => {
    const e = await employee();
    await setup(e.id);
    const a = await request(e, "2030-02-02", "2030-02-06");
    expect((await approve(a)).kind).toBe("ok");
    expect((await serviceDetail(sql, e.id)).probationUsed).toBe(5);
    expect((await servicePeriods(sql, e.id))[0]?.available).toBe(16);
    const b = await request(e, "2030-02-09");
    expect(await approve(b)).toMatchObject({
      kind: "insufficient_annual_leave",
      message: expect.stringContaining("probation"),
    });
    const profile = (await serviceProfile(sql, e.id))!;
    await changeServiceLeave(sql, e.id, hr, {
      action: "probation",
      version: profile.version,
      probationEnd: profile.probationEnd,
      allowance: 7,
      note: "HR approved seven days",
    });
    expect(
      (
        await performApprovalActionPostgres(sql, hr, b, {
          action: "approve",
          version: (await detail(b)).version,
          balanceVerified: true,
        })
      ).kind,
    ).toBe("ok");
    expect(
      (
        await performApprovalActionPostgres(sql, director, b, {
          action: "approve",
          version: (await detail(b)).version,
        })
      ).kind,
    ).toBe("ok");
    expect(
      (
        await performApprovalActionPostgres(sql, director, a, {
          action: "cancel",
          version: (await detail(a)).version,
          note: "Cancel test",
        })
      ).kind,
    ).toBe("ok");
    expect((await serviceDetail(sql, e.id)).probationUsed).toBe(1);
    expect((await servicePeriods(sql, e.id))[0]?.available).toBe(20);
  });
  it("borrows across a two-year contract and reverses exact funding after a date edit", async () => {
    const e = await employee();
    await setup(e.id, {
      employeeType: "existing",
      probationEnd: null,
      openingRemaining: [2, 21],
    });
    const id = await request(e, "2030-07-06", "2030-07-10");
    expect((await approve(id)).kind).toBe("ok");
    expect((await servicePeriods(sql, e.id)).map((p) => p.available)).toEqual([
      0, 18,
    ]);
    expect((await servicePeriods(sql, e.id))[1]?.borrowed).toBe(3);
    const edit = await updateLeaveRequestDatesPostgres(sql, director, id, {
      startDate: "2030-07-13",
      endDate: "2030-07-14",
      version: (await detail(id)).version,
      note: "Shorten test leave",
    });
    expect(edit.kind).toBe("ok");
    expect((await servicePeriods(sql, e.id)).map((p) => p.available)).toEqual([
      0, 21,
    ]);
    const prior = (await serviceProfile(sql, e.id))!.version;
    expect(
      (
        await updateLeaveRequestDatesPostgres(sql, director, id, {
          startDate: "2032-02-02",
          endDate: "2032-02-03",
          version: (await detail(id)).version,
          note: "Uncovered dates",
        })
      ).kind,
    ).toBe("insufficient_annual_leave");
    expect((await serviceProfile(sql, e.id))!.version).toBe(prior);
    expect((await detail(id)).startDate).toBe("2030-07-13");
  });
  it("serializes competing final approvals against one remaining day", async () => {
    const e = await employee();
    await setup(e.id, {
      employeeType: "existing",
      probationEnd: null,
      contractYears: 1,
      openingRemaining: [1],
    });
    const a = await request(e, "2030-07-01"),
      b = await request(e, "2030-07-02");
    expect((await approveToDirector(a)).kind).toBe("ok");
    expect((await approveToDirector(b)).kind).toBe("ok");
    const av = (await detail(a)).version,
      bv = (await detail(b)).version;
    const results = await Promise.all([
      performApprovalActionPostgres(sql, director, a, {
        action: "approve",
        version: av,
      }),
      performApprovalActionPostgres(sql, director, b, {
        action: "approve",
        version: bv,
      }),
    ]);
    expect(results.map((r) => r.kind).sort()).toEqual([
      "insufficient_annual_leave",
      "ok",
    ]);
    expect((await servicePeriods(sql, e.id))[0]?.available).toBe(0);
  });
  it("moves only HR-approved carryover, rejects duplicate stale decisions and preserves total", async () => {
    const e = await employee();
    await setup(e.id, {
      commencement: "2020-03-15",
      contractStart: "2020-03-15",
      employeeType: "existing",
      probationEnd: null,
      openingRemaining: [8, 21],
    });
    const p = (await servicePeriods(sql, e.id))[0]!;
    const version = (await serviceProfile(sql, e.id))!.version;
    const command = {
      action: "carryover" as const,
      version,
      periodId: p.id,
      days: 5,
      note: "HR approved five days",
    };
    await changeServiceLeave(sql, e.id, hr, command);
    expect((await servicePeriods(sql, e.id)).map((p) => p.available)).toEqual([
      3, 26,
    ]);
    await expect(changeServiceLeave(sql, e.id, hr, command)).rejects.toThrow(
      "changed",
    );
    await expect(
      changeServiceLeave(sql, e.id, hr, {
        ...command,
        version: version + 1,
        days: 4,
      }),
    ).rejects.toThrow("exceeds");
    await expect(
      sql`update public.service_leave_ledger set days=100 where employee_id=${e.id}`,
    ).rejects.toThrow("immutable");
  });
  it("preserves opening balances and maps approved historical requests exactly once", async () => {
    const e = await employee();
    const id = await request(e, "2030-07-06", "2030-07-10");
    expect((await approve(id)).kind).toBe("ok");
    const before =
      await sql`select id,days_delta from public.annual_leave_ledger where employee_id=${e.id}`;
    await setup(e.id, {
      employeeType: "existing",
      probationEnd: null,
      openingRemaining: [12, 21],
    });
    expect((await servicePeriods(sql, e.id)).map((p) => p.available)).toEqual([
      12, 21,
    ]);
    await expect(
      changeServiceLeave(sql, e.id, hr, { action: "preview", setup: defaults }),
    ).rejects.toThrow("already");
    expect(
      (
        await performApprovalActionPostgres(sql, director, id, {
          action: "cancel",
          version: (await detail(id)).version,
          note: "Cancel imported request",
        })
      ).kind,
    ).toBe("ok");
    expect((await servicePeriods(sql, e.id))[0]?.available).toBe(17);
    expect(
      await sql`select id,days_delta from public.annual_leave_ledger where employee_id=${e.id}`,
    ).toEqual(before);
  });
  it("records renewals without resetting existing periods and warns about missing contracts", async () => {
    const e = await employee();
    await setup(e.id, {
      employeeType: "existing",
      probationEnd: null,
      contractYears: 1,
      openingRemaining: [16],
    });
    const id = await request(e, "2031-07-01");
    const queue = await listApprovalRequestsPostgres(
      sql,
      director,
      requestListQuerySchema.parse({ employeeId: e.id, view: "all" }),
    );
    expect(queue).toMatchObject({
      kind: "ok",
      requests: [{ annualLeaveWarning: true }],
    });
    expect((await detail(id)).annualLeaveImpacts[0]?.policyMessage).toContain(
      "contract",
    );
    await changeServiceLeave(sql, e.id, hr, {
      action: "renew",
      version: (await serviceProfile(sql, e.id))!.version,
      years: 2,
      entitlement: 21,
      note: "Signed new contract",
    });
    expect((await servicePeriods(sql, e.id)).map((p) => p.available)).toEqual([
      16, 21, 21,
    ]);
    expect((await serviceProfile(sql, e.id))!.commencement).toBe("2030-01-01");
  });
  it("queues one HR reminder per period, catches up within 60 days, and excludes stale recipients", async () => {
    const [clock] =
      await sql`select (now() at time zone 'Asia/Riyadh')::date::text as today`;
    const end = addDays(clock!.today, 59);
    const start = anniversary(end, -1);
    const e = await employee();
    await setup(e.id, {
      commencement: start,
      contractStart: start,
      employeeType: "existing",
      probationEnd: null,
      contractYears: 1,
      openingRemaining: [8],
    });
    await sql`select public.enqueue_service_leave_reminders()`;
    await sql`select public.enqueue_service_leave_reminders()`;
    const jobs =
      await sql`select j.* from public.notification_outbox j join public.service_leave_periods p on p.id=j.service_period_id where p.employee_id=${e.id}`;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.recipient_user_id).toBe(hr.id);
    expect(jobs[0]!.event_type).toBe("annual_leave_reminder");
    const claims =
      await sql`select * from public.claim_service_leave_reminders(25,'test',300)`;
    expect(claims.some((c) => c.id === jobs[0]!.id)).toBe(true);
    expect(
      await sql`select * from public.claim_service_leave_reminders(25,'test-again',300)`,
    ).toHaveLength(0);
    await sql`update public.users set is_active=false where id=${hr.id}`;
    expect(
      (
        await sql`select public.notification_is_current(j) as current from public.notification_outbox j where id=${jobs[0]!.id}`
      )[0]!.current,
    ).toBe(false);
    await sql`update public.users set is_active=true where id=${hr.id}`;
  });
});
