import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildEmployeeRequestsWorkbook } from "./employee-requests";
import type { EmployeeRequestExport } from "@/lib/domain/employee-request-export";

export function sampleEmployeeReport(): EmployeeRequestExport {
  const request: EmployeeRequestExport["requests"][number] = {
    id: "request-1",
    externalRequestId: "source-1",
    employeeId: "employee-1",
    employeeName: "موظف تجريبي",
    employeeEmail: "sample@example.test",
    requestKind: "leave",
    departmentCode: "nursing",
    departmentName: "Nursing",
    leaveType: "full_day",
    leaveCategoryCode: "annual_leave",
    leaveCategory: "Annual leave",
    startDate: "2026-12-03",
    endDate: "2026-12-05",
    startTime: null,
    endTime: null,
    status: "pending",
    workflowStage: "hr_review",
    decisionState: "supervisor_approved",
    submittedAt: "2026-12-02T22:30:00Z",
    annualLeaveDays: 2,
    annualLeaveWarning: false,
    approvalCycle: 1,
    approvalMode: "supervisor_then_director",
    version: 1,
    assignedManager: null,
    supervisorEmail: null,
    allowedActions: [],
    canAssign: false,
    canEditDates: false,
    durationMinutes: null,
    source: "test",
    reason: '=HYPERLINK("https://example.test","test")',
    notes: "إجازة تجريبية",
    reviewLater: { since: "2026-12-01T00:00:00Z", note: "Review later" },
  };
  return {
    employee: {
      id: "employee-1",
      displayName: "موظف تجريبي",
      email: "sample@example.test",
      departmentName: "Nursing",
      isActive: false,
    },
    requests: [
      request,
      {
        ...request,
        id: "request-2",
        requestKind: "excuse",
        status: "approved",
        workflowStage: "complete",
        reviewLater: null,
        startTime: "09:15",
        endTime: "10:45",
        annualLeaveDays: null,
      },
    ],
  };
}

describe("employee Excel reports", () => {
  it("round trips Unicode, dates, all statuses and deferred requests without executing text as formulas", async () => {
    const bytes = await buildEmployeeRequestsWorkbook(
      sampleEmployeeReport(),
      new Date("2026-12-03T00:00:00Z"),
    );
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(bytes.buffer);
    expect(workbook.worksheets.map((s) => s.name)).toEqual([
      "Employee summary",
      "Leave requests",
      "Excuse requests",
    ]);
    const summary = workbook.getWorksheet("Employee summary")!;
    expect(summary.getCell("B2").value).toBe("موظف تجريبي");
    expect(summary.getCell("B6").value).toBe("Archived");
    expect(summary.getCell("B9").value).toBe(2);
    const leave = workbook.getWorksheet("Leave requests")!;
    const column = (sheet: ExcelJS.Worksheet, name: string) =>
      sheet.getRow(1).values instanceof Array
        ? (sheet.getRow(1).values as ExcelJS.CellValue[]).indexOf(name)
        : -1;
    expect(leave.getCell(2, column(leave, "Reason")).type).toBe(
      ExcelJS.ValueType.String,
    );
    expect(leave.getCell(2, column(leave, "Reason")).value).toBe(
      sampleEmployeeReport().requests[0]!.reason,
    );
    expect(leave.getCell(2, column(leave, "Notes")).value).toBe(
      "إجازة تجريبية",
    );
    expect(leave.getCell(2, column(leave, "Queue")).value).toBe("Review later");
    expect(leave.getCell("F2").value).toEqual(new Date("2026-12-03T00:00:00Z"));
    expect(leave.getCell("B2").value).toContain("03/12/2026");
    expect(leave.getCell("B2").value).toContain("01:30");
    const excuse = workbook.getWorksheet("Excuse requests")!;
    expect(excuse.getCell(2, column(excuse, "Duration (minutes)")).value).toBe(
      90,
    );
    expect(excuse.getCell(2, column(excuse, "Status")).value).toBe("Approved");
  });

  it("exports more than a UI page and produces useful empty reports", async () => {
    const report = sampleEmployeeReport();
    report.requests = Array.from({ length: 301 }, (_, index) => ({
      ...report.requests[0]!,
      id: `request-${index}`,
    }));
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(
      (await buildEmployeeRequestsWorkbook(report)).buffer,
    );
    expect(workbook.getWorksheet("Leave requests")!.rowCount).toBe(302);
    expect(workbook.getWorksheet("Excuse requests")!.rowCount).toBe(1);
    report.requests = [];
    await workbook.xlsx.load(
      (await buildEmployeeRequestsWorkbook(report)).buffer,
    );
    expect(workbook.getWorksheet("Employee summary")!.getCell("B9").value).toBe(
      0,
    );
    expect(workbook.getWorksheet("Leave requests")!.rowCount).toBe(1);
  });
});
