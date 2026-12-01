import { createHash, randomUUID } from "node:crypto";
import { readBatch } from "@/lib/database/read-batch";
import type {
  PostgresClient,
  PostgresTransaction,
} from "@/lib/database/postgres";
import { isServiceLeaveEnabled } from "@/lib/config/service-leave";
import {
  addDays,
  anniversary,
  allocateServiceDays,
  riyadhToday,
  type ServiceProfile,
  type ServicePeriod,
  type ServiceSetup,
  type serviceCommandSchema,
} from "@/lib/domain/service-leave";
import type { z } from "zod";
import type { AnnualLeaveDebitResult } from "@/lib/database/annual-leave-repository";
import type { AnnualLeaveImpact } from "@/lib/domain/annual-leave";

type Sql = PostgresClient | PostgresTransaction;
const day = (v: Date | string) =>
  v instanceof Date ? v.toISOString().slice(0, 10) : v.slice(0, 10);
export class ServiceLeaveError extends Error {}
export async function lockServiceEmployee(
  sql: PostgresTransaction,
  id: string,
) {
  if (isServiceLeaveEnabled())
    await sql`select pg_advisory_xact_lock(hashtextextended(${"service-leave:" + id}, 0))`;
}
export async function serviceProfile(
  sql: Sql,
  id: string,
): Promise<ServiceProfile | null> {
  if (!isServiceLeaveEnabled()) return null;
  const [r] =
    await sql`select * from public.employee_leave_profiles where employee_id=${id}`;
  return r
    ? {
        commencement: day(r.commencement),
        employeeType: r.employee_type,
        probationEnd: r.probation_end ? day(r.probation_end) : null,
        probationAllowance: r.probation_allowance,
        version: r.version,
      }
    : null;
}
export async function servicePeriods(
  sql: Sql,
  id: string,
): Promise<ServicePeriod[]> {
  const rows = await sql`select p.*, coalesce(sum(l.days),0)::int as delta,
    coalesce(sum(l.days) filter(where l.kind in ('debit','credit')),0)::int as request_delta,
    coalesce(sum(l.days) filter(where l.kind in ('debit','credit') and l.borrowed),0)::int as borrowed_delta,
    coalesce(sum(l.days) filter(where l.kind not in ('debit','credit')),0)::int as adjustment,
    (select count(*)::int from public.annual_leave_request_dates d join public.leave_requests r on r.id=d.leave_request_id and r.approval_cycle=d.approval_cycle
      where d.employee_id=p.employee_id and r.status='pending' and d.leave_date>=p.starts_on and d.leave_date<p.ends_on) as pending
    from public.service_leave_periods p left join public.service_leave_ledger l on l.period_id=p.id
    where p.employee_id=${id} group by p.id order by p.starts_on`;
  return rows.map((r) => ({
    id: r.id,
    contractId: r.contract_id,
    start: day(r.starts_on),
    end: day(r.ends_on),
    entitlement: r.entitlement,
    available: r.entitlement + r.delta,
    used: -r.request_delta,
    borrowed: -r.borrowed_delta,
    adjustment: r.adjustment,
    pending: r.pending,
  }));
}
async function probationUsage(sql: Sql, id: string, profile: ServiceProfile) {
  if (!profile.probationEnd) return 0;
  const [r] =
    await sql`select (select probation_opening_used from public.employee_leave_profiles where employee_id=${id}) - coalesce(sum(days),0)::int as used from public.service_leave_ledger
    where employee_id=${id} and kind in ('debit','credit') and leave_date >= ${profile.commencement}::date and leave_date < ${profile.probationEnd}::date`;
  return r?.used ?? 0;
}
export async function serviceDetail(sql: Sql, id: string) {
  const [employee] =
    await sql`select e.id,e.display_name as name,e.is_active,d.name as department from public.employees e join public.departments d on d.code=e.department_code where e.id=${id}`;
  if (!employee) throw new ServiceLeaveError("Employee not found");
  const profile = await serviceProfile(sql, id);
  const periods = profile ? await servicePeriods(sql, id) : [];
  const audit = profile
    ? await sql`select a.id,a.action,a.details,a.note,a.created_at,u.display_name as actor from public.service_leave_audit a join public.users u on u.id=a.actor_id where a.employee_id=${id} order by a.created_at desc limit 100`
    : [];
  const ledger = profile
    ? await sql`select l.*,u.display_name as actor from public.service_leave_ledger l join public.users u on u.id=l.actor_id where l.employee_id=${id} order by l.created_at desc,l.id limit 500`
    : [];
  const legacy =
    await sql`select a.leave_year as year, a.entitlement_days + coalesce(sum(l.days_delta),0)::int as available
    from public.annual_leave_accounts a left join public.annual_leave_ledger l using(employee_id,leave_year)
    where a.employee_id=${id} group by a.employee_id,a.leave_year,a.entitlement_days order by a.leave_year`;
  return {
    employee,
    profile,
    periods,
    probationUsed: profile ? await probationUsage(sql, id, profile) : 0,
    audit,
    ledger,
    legacy,
    today: riyadhToday(),
  };
}
export async function listServiceEmployees(sql: Sql) {
  return sql`select e.id,e.display_name as name,e.is_active as active,d.name as department,p.commencement::text,p.version,
    exists(select 1 from public.service_leave_periods s where s.employee_id=e.id and s.ends_on <= (now() at time zone 'Asia/Riyadh')::date and s.entitlement + coalesce((select sum(l.days) from public.service_leave_ledger l where l.period_id=s.id),0)>0) as carryover_due,
    exists(select 1 from public.service_leave_periods s where s.employee_id=e.id and (now() at time zone 'Asia/Riyadh')::date >= s.ends_on-60 and (now() at time zone 'Asia/Riyadh')::date < s.ends_on and s.entitlement + coalesce((select sum(l.days) from public.service_leave_ledger l where l.period_id=s.id),0)>0) as reminder_due
    from public.employees e join public.departments d on d.code=e.department_code left join public.employee_leave_profiles p on p.employee_id=e.id order by e.display_name`;
}
async function audit(
  sql: PostgresTransaction,
  id: string,
  actor: string,
  action: string,
  details: object,
  note: string,
) {
  await sql`insert into public.service_leave_audit(employee_id,actor_id,action,details,note) values(${id},${actor},${action},${JSON.stringify(details)}::jsonb,${note})`;
}
async function createContract(
  sql: PostgresTransaction,
  id: string,
  commencement: string,
  start: string,
  years: number,
  entitlement: number,
) {
  const offset = Number(start.slice(0, 4)) - Number(commencement.slice(0, 4));
  const end = anniversary(commencement, offset + years);
  const overlap =
    await sql`select id from public.employee_leave_contracts where employee_id=${id} and starts_on<${end}::date and ends_on>${start}::date`;
  if (overlap.length)
    throw new ServiceLeaveError("This contract overlaps an existing contract");
  const [contract] =
    await sql`insert into public.employee_leave_contracts(employee_id,starts_on,ends_on,years) values(${id},${start}::date,${end}::date,${years}) returning id`;
  if (!contract) throw new Error("Contract insert failed");
  for (let i = 0; i < years; i++)
    await sql`insert into public.service_leave_periods(employee_id,contract_id,starts_on,ends_on,entitlement) values(${id},${contract.id},${anniversary(commencement, offset + i)}::date,${anniversary(commencement, offset + i + 1)}::date,${entitlement})`;
}
async function writeAllocations(
  sql: PostgresTransaction,
  id: string,
  requestId: string,
  cycle: number,
  actor: string,
  allocations: ReturnType<typeof allocateServiceDays>["allocations"],
  note: string,
) {
  for (const a of allocations)
    await sql`insert into public.service_leave_ledger(employee_id,period_id,kind,days,request_id,approval_cycle,leave_date,borrowed,actor_id,note)
    values(${id},${a.periodId},'debit',-1,${requestId},${cycle},${a.date}::date,${a.borrowed},${actor},${note})`;
}
class PreviewRollback extends Error {
  constructor(readonly preview: unknown) {
    super("preview");
  }
}
export async function changeServiceLeave(
  sql: PostgresClient,
  id: string,
  actor: { id: string; role: string },
  command: z.infer<typeof serviceCommandSchema>,
) {
  if (
    !isServiceLeaveEnabled() ||
    !["director", "hr_manager"].includes(actor.role)
  )
    throw new ServiceLeaveError("Access denied");
  try {
    return await sql.begin(async (tx) => {
      await lockServiceEmployee(tx, id);
      const [employee] =
        await tx`select id from public.employees where id=${id} and is_active`;
      if (!employee) throw new ServiceLeaveError("Active employee not found");
      const profile = await serviceProfile(tx, id);
      if (command.action === "preview" || command.action === "activate") {
        if (profile)
          throw new ServiceLeaveError(
            "This employee already uses commencement-based leave",
          );
        const s: ServiceSetup = command.setup;
        const historical =
          await tx`select d.leave_request_id,d.approval_cycle,d.leave_date::text from public.annual_leave_request_dates d
          join public.leave_requests r on r.id=d.leave_request_id and r.approval_cycle=d.approval_cycle
          where d.employee_id=${id} and r.status='approved' and r.leave_category_code='annual_leave' order by d.leave_date,d.leave_request_id`;
        const oldLedger =
          await tx`select id,days_delta from public.annual_leave_ledger where employee_id=${id} order by id`;
        const { previewToken: _token, ...spec } = s;
        void _token;
        const token = createHash("sha256")
          .update(JSON.stringify({ spec, historical, oldLedger }))
          .digest("hex");
        if (command.action === "activate" && s.previewToken !== token)
          throw new ServiceLeaveError(
            "Balances or details changed. Preview the opening balances again.",
          );
        const missing =
          await tx`select r.id from public.leave_requests r where r.employee_id=${id} and r.status='approved' and r.leave_category_code='annual_leave'
          and r.end_date>=${s.contractStart}::date and not exists(select 1 from public.annual_leave_request_dates d where d.leave_request_id=r.id and d.approval_cycle=r.approval_cycle)`;
        if (missing.length)
          throw new ServiceLeaveError(
            "Approved leave has no accounting dates. Reconcile these requests before activation: " +
              missing.map((r) => r.id).join(", "),
          );
        await tx`insert into public.employee_leave_profiles(employee_id,commencement,employee_type,probation_end,probation_allowance) values(${id},${s.commencement}::date,${s.employeeType},${s.employeeType === "new" ? s.probationEnd : null}::date,${s.probationAllowance})`;
        await createContract(
          tx,
          id,
          s.commencement,
          s.contractStart,
          s.contractYears,
          s.entitlement,
        );
        const currentProfile = (await serviceProfile(tx, id))!;
        let periods = await servicePeriods(tx, id);
        const end = periods.at(-1)!.end;
        const future = historical.filter((r) => r.leave_date >= end);
        if (future.length)
          throw new ServiceLeaveError(
            "Approved future leave extends past this contract. Choose a contract covering all approved future leave before activation.",
          );
        const selected = historical.filter(
          (r) => r.leave_date >= s.contractStart,
        );
        for (const row of selected) {
          const plan = allocateServiceDays({
            dates: [row.leave_date],
            periods,
            profile: currentProfile,
            probationUsed: 0,
            historical: true,
          });
          if (plan.error) throw new ServiceLeaveError(plan.error);
          await writeAllocations(
            tx,
            id,
            row.leave_request_id,
            row.approval_cycle,
            actor.id,
            plan.allocations,
            "Migrated approved leave: " + s.note,
          );
          const a = plan.allocations[0]!;
          periods = periods.map((p) =>
            p.id === a.periodId ? { ...p, available: p.available - 1 } : p,
          );
        }
        const reconciliation = [];
        for (let i = 0; i < periods.length; i++) {
          const p = periods[i]!;
          const adjustment = s.openingRemaining[i]! - p.available;
          reconciliation.push({
            start: p.start,
            end: addDays(p.end, -1),
            entitlement: p.entitlement,
            afterImportedApprovals: p.available,
            openingAdjustment: adjustment,
            confirmedRemaining: s.openingRemaining[i],
          });
          if (adjustment)
            await tx`insert into public.service_leave_ledger(employee_id,period_id,kind,days,actor_id,note) values(${id},${p.id},'opening',${adjustment},${actor.id},${s.note})`;
        }
        const importedProbationUsed = await probationUsage(
          tx,
          id,
          currentProfile,
        );
        if (s.employeeType === "new" && s.probationUsed < importedProbationUsed)
          throw new ServiceLeaveError(
            `There are already ${importedProbationUsed} approved probation days. Enter at least this amount as probation days already used.`,
          );
        if (s.employeeType === "new")
          await tx`update public.employee_leave_profiles set probation_opening_used=${s.probationUsed - importedProbationUsed} where employee_id=${id}`;
        const preview = {
          token,
          reconciliation,
          importedDays: selected.length,
          probationUsed: await probationUsage(tx, id, currentProfile),
        };
        if (command.action === "preview") throw new PreviewRollback(preview);
        await audit(
          tx,
          id,
          actor.id,
          "activate",
          { ...spec, ...preview },
          s.note,
        );
      } else {
        if (!profile)
          throw new ServiceLeaveError("Configure employment details first");
        if (command.version !== profile.version)
          throw new ServiceLeaveError(
            "The account changed. Refresh before saving.",
          );
        const periods = await servicePeriods(tx, id);
        if (command.action === "renew") {
          await createContract(
            tx,
            id,
            profile.commencement,
            periods.at(-1)!.end,
            command.years,
            command.entitlement,
          );
        } else if (command.action === "probation") {
          if (
            command.probationEnd &&
            command.probationEnd <= profile.commencement
          )
            throw new ServiceLeaveError(
              "Probation must end after commencement",
            );
          if (command.allowance > periods[0]!.entitlement)
            throw new ServiceLeaveError(
              "Probation allowance cannot exceed the first year's entitlement",
            );
          const used = await probationUsage(tx, id, {
            ...profile,
            probationEnd: command.probationEnd,
          });
          if (command.probationEnd && command.allowance < used)
            throw new ServiceLeaveError(
              `Already approved ${used} days during this probation period`,
            );
          await tx`update public.employee_leave_profiles set probation_end=${command.probationEnd}::date,probation_allowance=${command.allowance} where employee_id=${id}`;
        } else {
          const p = periods.find((p) => p.id === command.periodId);
          if (!p) throw new ServiceLeaveError("Leave period not found");
          if (command.action === "adjust") {
            if (p.available + command.days < 0)
              throw new ServiceLeaveError(
                "Adjustment would make the balance negative",
              );
            await tx`insert into public.service_leave_ledger(employee_id,period_id,kind,days,actor_id,note) values(${id},${p.id},'adjustment',${command.days},${actor.id},${command.note})`;
          } else {
            if (p.end > riyadhToday())
              throw new ServiceLeaveError(
                "Carryover is approved after the leave year ends; the reminder gives HR time to plan",
              );
            const next = periods.find((next) => next.start === p.end);
            if (!next)
              throw new ServiceLeaveError(
                "Confirm the next contract before carrying days forward",
              );
            if (command.days > p.available)
              throw new ServiceLeaveError(
                "Carryover exceeds the current unused balance",
              );
            const transfer = randomUUID();
            for (const [period, days, kind] of [
              [p.id, -command.days, "carry_out"],
              [next.id, command.days, "carry_in"],
            ] as const)
              await tx`insert into public.service_leave_ledger(employee_id,period_id,kind,days,transfer_id,actor_id,note) values(${id},${period},${kind},${days},${transfer},${actor.id},${command.note})`;
          }
        }
        await tx`update public.employee_leave_profiles set version=version+1 where employee_id=${id}`;
        await audit(tx, id, actor.id, command.action, command, command.note);
      }
      return { detail: await serviceDetail(tx, id) };
    });
  } catch (error) {
    if (error instanceof PreviewRollback) return { preview: error.preview };
    throw error;
  }
}

export async function serviceRequestPlan(
  sql: Sql,
  input: { employeeId: string; requestId: string; approvalCycle: number },
) {
  const profile = await serviceProfile(sql, input.employeeId);
  if (!profile) return null;
  const [dates, periods, probationUsed] = await readBatch([
    () =>
      sql`select leave_date::text from public.annual_leave_request_dates where leave_request_id=${input.requestId} and approval_cycle=${input.approvalCycle} order by leave_date`,
    () => servicePeriods(sql, input.employeeId),
    () => probationUsage(sql, input.employeeId, profile),
  ]);
  const plan = allocateServiceDays({
    dates: dates.map((r) => r.leave_date),
    periods,
    profile,
    probationUsed,
  });
  return {
    ...plan,
    periods,
    profile,
    dates: dates.map((r) => r.leave_date as string),
  };
}
export async function validateServiceRequest(
  sql: PostgresTransaction,
  input: { employeeId: string; requestId: string; approvalCycle: number },
  write?: { actorUserId: string; note: string | null },
): Promise<AnnualLeaveDebitResult | null> {
  if (!isServiceLeaveEnabled()) return null;
  await lockServiceEmployee(sql, input.employeeId);
  const plan = await serviceRequestPlan(sql, input);
  if (!plan) return null;
  if (!plan.dates.length) return { kind: "annual_no_chargeable_days" };
  const overlaps =
    await sql`select distinct d.leave_date::text from public.annual_leave_request_dates d join public.leave_requests r on r.id=d.leave_request_id and r.approval_cycle=d.approval_cycle
    where d.employee_id=${input.employeeId} and d.leave_request_id<>${input.requestId} and r.status='approved' and d.leave_date = any(${plan.dates}::date[])`;
  if (overlaps.length)
    return {
      kind: "annual_leave_overlap",
      dates: overlaps.map((r) => r.leave_date),
    };
  const balances = plan.periods
    .filter(
      (p) =>
        plan.dates.some((d) => d >= p.start && d < p.end) ||
        plan.allocations.some((a) => a.periodId === p.id),
    )
    .map((p) => ({
      year: Number(p.start.slice(0, 4)),
      periodLabel: `${p.start} – ${addDays(p.end, -1)}`,
      availableDays: p.available,
      requestedDays: plan.allocations.filter((a) => a.periodId === p.id).length,
    }));
  if (plan.error)
    return { kind: "insufficient_annual_leave", balances, message: plan.error };
  if (write) {
    await writeAllocations(
      sql,
      input.employeeId,
      input.requestId,
      input.approvalCycle,
      write.actorUserId,
      plan.allocations,
      write.note || "Final approval",
    );
    await sql`update public.employee_leave_profiles set version=version+1 where employee_id=${input.employeeId}`;
  }
  return { kind: "ok", balances };
}
export async function creditServiceRequest(
  sql: PostgresTransaction,
  input: {
    requestId: string;
    approvalCycle: number;
    actorUserId: string;
    note: string;
  },
): Promise<boolean> {
  if (!isServiceLeaveEnabled()) return false;
  const [r] =
    await sql`select employee_id from public.leave_requests where id=${input.requestId}`;
  if (!r?.employee_id) return false;
  await lockServiceEmployee(sql, r.employee_id);
  if (!(await serviceProfile(sql, r.employee_id))) return false;
  await sql`insert into public.service_leave_ledger(employee_id,period_id,kind,days,request_id,approval_cycle,leave_date,borrowed,reversal_id,actor_id,note)
    select l.employee_id,l.period_id,'credit',1,l.request_id,l.approval_cycle,l.leave_date,l.borrowed,l.id,${input.actorUserId},${input.note} from public.service_leave_ledger l
    where l.request_id=${input.requestId} and l.approval_cycle=${input.approvalCycle} and l.kind='debit' and not exists(select 1 from public.service_leave_ledger c where c.reversal_id=l.id)`;
  await sql`update public.employee_leave_profiles set version=version+1 where employee_id=${r.employee_id}`;
  // The old calendar-year ledger is a frozen record once this employee is activated.
  return true;
}
export async function serviceRequestImpacts(
  sql: Sql,
  input: {
    employeeId: string;
    requestId: string;
    approvalCycle: number;
    status: string;
  },
): Promise<AnnualLeaveImpact[] | null> {
  if (!isServiceLeaveEnabled()) return null;
  const plan = await serviceRequestPlan(sql, input);
  if (!plan) return null;
  const booked =
    input.status === "pending"
      ? []
      : await sql`select period_id,count(*)::int as days from public.service_leave_ledger where request_id=${input.requestId} and approval_cycle=${input.approvalCycle} and kind='debit' group by period_id`;
  const result: AnnualLeaveImpact[] = plan.periods
    .filter(
      (p) =>
        plan.dates.some((d) => d >= p.start && d < p.end) ||
        plan.allocations.some((a) => a.periodId === p.id) ||
        booked.some((r) => r.period_id === p.id),
    )
    .map((p) => {
      const charge =
        input.status === "pending"
          ? plan.error
            ? plan.dates.filter((d) => d >= p.start && d < p.end).length
            : plan.allocations.filter((a) => a.periodId === p.id).length
          : Number(booked.find((r) => r.period_id === p.id)?.days ?? 0);
      return {
        year: Number(p.start.slice(0, 4)),
        periodLabel: `${p.start} – ${addDays(p.end, -1)}`,
        policyMessage: input.status === "pending" ? plan.error : null,
        chargeDays: charge,
        availableDays: p.available,
        availableAfterApproval:
          p.available - (input.status === "pending" ? charge : 0),
        entitlementDays: p.entitlement,
        adjustmentDays: p.adjustment,
        usedDays: p.used,
        pendingDays: p.pending,
        insufficient: input.status === "pending" && !!plan.error,
      };
    });
  if (!result.length && plan.error)
    result.push({
      year: Number(plan.dates[0]?.slice(0, 4) ?? 0),
      periodLabel: "Contract required",
      policyMessage: plan.error,
      chargeDays: plan.dates.length,
      availableDays: 0,
      availableAfterApproval: -plan.dates.length,
      entitlementDays: 0,
      adjustmentDays: 0,
      usedDays: 0,
      pendingDays: 0,
      insufficient: true,
    });
  return result;
}
