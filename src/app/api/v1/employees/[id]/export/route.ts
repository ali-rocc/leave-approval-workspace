import { requireApiSession } from "@/lib/auth/server";
import { getDatabase } from "@/lib/database/client";
import { listAnnualLeaveBalances } from "@/lib/database/annual-leave-repository";
import { getEmployeeRequestExportPostgres } from "@/lib/database/postgres-approval-repository";
import { isServiceLeaveEnabled } from "@/lib/config/service-leave";
import { currentAnnualLeaveYear } from "@/lib/domain/annual-leave";
import {
  buildEmployeeRequestsWorkbook,
  EXCEL_CONTENT_TYPE,
} from "@/lib/exports/employee-requests";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<Response> {
  const session = await requireApiSession(request, ["director", "hr_manager"]);
  if (session instanceof Response) return session;
  const { id } = await context.params;
  if (!id || id.length > 200) {
    return Response.json(
      { error: { message: "Invalid employee ID." } },
      { status: 422, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  const database = await getDatabase();
  const report = await getEmployeeRequestExportPostgres(
    database,
    session.user,
    id,
  );
  if (!report) {
    return Response.json(
      { error: { message: "Employee not found." } },
      { status: 404, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  const currentYear = currentAnnualLeaveYear();
  const balances = await listAnnualLeaveBalances(database, {
    year: currentYear,
  });
  const balance = balances.find((item) => item.employeeId === id);
  const [profile] = isServiceLeaveEnabled()
    ? await database<
        { commencement: string }[]
      >`select commencement::text from public.employee_leave_profiles where employee_id = ${id}`
    : [];
  const body = await buildEmployeeRequestsWorkbook({
    ...report,
    employee: {
      ...report.employee,
      annualLeaveAvailableDays: balance?.availableDays ?? null,
      annualLeavePendingDays: balance?.pendingDays ?? null,
      annualLeaveYear: currentYear,
      contractCommencement: profile?.commencement ?? null,
    },
  });
  const filename = `employee-${id.replace(/[^a-zA-Z0-9_-]/gu, "_")}-requests.xlsx`;
  return new Response(body, {
    headers: {
      "Content-Type": EXCEL_CONTENT_TYPE,
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
