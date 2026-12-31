import { requireApiSession, validateMutationOrigin } from "@/lib/auth/server";
import { getDatabase } from "@/lib/database/client";
import { listRosterEmployees } from "@/lib/database/employee-repository";
import { getEmployeeRequestExportPostgres } from "@/lib/database/postgres-approval-repository";
import { listAnnualLeaveBalances } from "@/lib/database/annual-leave-repository";
import { currentAnnualLeaveYear } from "@/lib/domain/annual-leave";
import { isServiceLeaveEnabled } from "@/lib/config/service-leave";
import {
  buildRegistryRequestsWorkbook,
  EXCEL_CONTENT_TYPE,
} from "@/lib/exports/employee-requests";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  const session = await requireApiSession(request, ["director", "hr_manager"]);
  if (session instanceof Response) return session;
  if (!validateMutationOrigin(request))
    return Response.json(
      { error: { message: "The request origin is not allowed." } },
      { status: 403 },
    );
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: { message: "Body must be valid JSON." } },
      { status: 400 },
    );
  }
  const input = body as { employeeIds?: unknown; all?: unknown };
  if (
    input.all !== true &&
    (!Array.isArray(input.employeeIds) ||
      input.employeeIds.length === 0 ||
      input.employeeIds.length > 500 ||
      input.employeeIds.some((id) => typeof id !== "string" || id.length > 200))
  ) {
    return Response.json(
      {
        error: {
          message: "Choose employees to export, or export the full registry.",
        },
      },
      { status: 422 },
    );
  }
  const database = await getDatabase();
  const ids =
    input.all === true
      ? (await listRosterEmployees(database)).map((employee) => employee.id)
      : [...new Set(input.employeeIds as string[])];
  if (ids.length === 0)
    return Response.json(
      { error: { message: "The registry has no employees." } },
      { status: 422 },
    );
  const reports = await Promise.all(
    ids.map((id) =>
      getEmployeeRequestExportPostgres(database, session.user, id),
    ),
  );
  if (reports.some((report) => report === null))
    return Response.json(
      {
        error: {
          message:
            "One or more employees could not be found. Refresh the directory and try again.",
        },
      },
      { status: 404 },
    );
  const currentYear = currentAnnualLeaveYear();
  const balances = await listAnnualLeaveBalances(database, {
    year: currentYear,
  });
  const balanceByEmployee = new Map(
    balances.map((balance) => [balance.employeeId, balance]),
  );
  const contractStarts = isServiceLeaveEnabled()
    ? await database<
        { employee_id: string; commencement: string }[]
      >`select employee_id, commencement::text from public.employee_leave_profiles where employee_id = any(${database.array(ids)}::text[])`
    : [];
  const contractStartByEmployee = new Map(
    contractStarts.map((profile) => [
      profile.employee_id,
      profile.commencement,
    ]),
  );
  const enrichedReports = reports
    .filter((report) => report !== null)
    .map((report) => {
      const balance = balanceByEmployee.get(report.employee.id);
      return {
        ...report,
        employee: {
          ...report.employee,
          annualLeaveAvailableDays: balance?.availableDays ?? null,
          annualLeavePendingDays: balance?.pendingDays ?? null,
          annualLeaveYear: currentYear,
          contractCommencement:
            contractStartByEmployee.get(report.employee.id) ?? null,
        },
      };
    });
  const bodyBytes = await buildRegistryRequestsWorkbook(enrichedReports);
  const filename =
    input.all === true
      ? "employee-registry-requests.xlsx"
      : "selected-employees-requests.xlsx";
  return new Response(bodyBytes, {
    headers: {
      "Content-Type": EXCEL_CONTENT_TYPE,
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
