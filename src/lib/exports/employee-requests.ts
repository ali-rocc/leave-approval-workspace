import ExcelJS from "exceljs";
import type { EmployeeRequestExport } from "@/lib/domain/employee-request-export";

export const EXCEL_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function title(value: string): string {
  return value
    .replaceAll("_", " ")
    .replace(/\b\w/gu, (letter) => letter.toUpperCase());
}

function riyadhTimestamp(value: string | Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(value));
}

function styleSheet(sheet: ExcelJS.Worksheet) {
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
  sheet.getRow(1).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF174D59" },
  };
  sheet.getRow(1).height = 30;
  sheet.getRow(1).alignment = { vertical: "middle", wrapText: true };
  sheet.properties.defaultRowHeight = 22;
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber > 1 && rowNumber % 2 === 0) {
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FFF1F6F7" },
        };
      });
    }
  });
  sheet.eachRow((row) => {
    row.alignment = { vertical: "top", wrapText: true };
  });
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, sheet.rowCount), column: sheet.columnCount },
  };
}

export async function buildRegistryRequestsWorkbook(
  reports: EmployeeRequestExport[],
  generatedAt = new Date(),
): Promise<Uint8Array<ArrayBuffer>> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Leave and Excuse Calendar";
  workbook.created = generatedAt;
  const overview = workbook.addWorksheet("Employee overview");
  overview.columns = [
    { header: "Employee", key: "employee", width: 32 },
    { header: "Employee ID", key: "id", width: 24 },
    { header: "Department", key: "department", width: 24 },
    { header: "Status", key: "status", width: 14 },
    { header: "Email", key: "email", width: 32 },
    {
      header: "Contract start",
      key: "contractStart",
      width: 16,
      style: { numFmt: "dd/mm/yy" },
    },
    { header: "Annual leave left (days)", key: "leaveLeft", width: 21 },
    { header: "Pending leave (days)", key: "pendingLeave", width: 19 },
    { header: "Balance year", key: "balanceYear", width: 13 },
    { header: "Requests", key: "count", width: 14 },
    { header: "Leave", key: "leave", width: 12 },
    { header: "Excuse", key: "excuse", width: 12 },
  ];
  overview.addRows(
    reports.map((report) => ({
      employee: report.employee.displayName,
      id: report.employee.id,
      department: report.employee.departmentName,
      status: report.employee.isActive ? "Active" : "Archived",
      email: report.employee.email ?? "",
      contractStart: report.employee.contractCommencement
        ? new Date(`${report.employee.contractCommencement}T00:00:00Z`)
        : null,
      leaveLeft: report.employee.annualLeaveAvailableDays ?? null,
      pendingLeave: report.employee.annualLeavePendingDays ?? null,
      balanceYear: report.employee.annualLeaveYear ?? null,
      count: report.requests.length,
      leave: report.requests.filter((r) => r.requestKind === "leave").length,
      excuse: report.requests.filter((r) => r.requestKind === "excuse").length,
    })),
  );
  overview.spliceRows(1, 0, [
    "EMPLOYEE REQUEST REGISTRY",
    "Generated (Asia/Riyadh)",
    riyadhTimestamp(generatedAt),
  ]);
  overview.mergeCells(1, 1, 1, 6);
  overview.getRow(1).getCell(7).value = "Generated (Asia/Riyadh)";
  overview.getRow(1).getCell(8).value = riyadhTimestamp(generatedAt);
  overview.getRow(1).height = 28;
  overview.getRow(1).font = {
    bold: true,
    size: 16,
    color: { argb: "FFFFFFFF" },
  };
  overview.getRow(1).fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF174D59" },
  };
  overview.views = [{ state: "frozen", ySplit: 2 }];
  const header = overview.getRow(2);
  header.values = [
    "Employee",
    "Employee ID",
    "Department",
    "Status",
    "Email",
    "Contract start",
    "Annual leave left (days)",
    "Pending leave (days)",
    "Balance year",
    "Requests",
    "Leave",
    "Excuse",
  ];
  header.font = { bold: true, color: { argb: "FFFFFFFF" } };
  header.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FF287888" },
  };
  overview.autoFilter = {
    from: { row: 2, column: 1 },
    to: { row: Math.max(2, overview.rowCount), column: 12 },
  };
  overview.eachRow((row, rowNumber) => {
    row.alignment = { vertical: "middle", wrapText: true };
    if (rowNumber > 2 && rowNumber % 2 === 1)
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FFF1F6F7" },
        };
      });
  });
  for (const kind of ["leave", "excuse"] as const) {
    const sheet = workbook.addWorksheet(
      kind === "leave" ? "Leave requests" : "Excuse requests",
    );
    sheet.columns = [
      { header: "Employee", key: "employee", width: 30 },
      { header: "Department", key: "department", width: 22 },
      { header: "Request ID", key: "id", width: 36 },
      { header: "Submitted (Riyadh)", key: "submitted", width: 22 },
      { header: "Category", key: "category", width: 20 },
      { header: "Type", key: "type", width: 18 },
      {
        header: "Start date",
        key: "start",
        width: 14,
        style: { numFmt: "dd mmm yyyy" },
      },
      {
        header: "End date",
        key: "end",
        width: 14,
        style: { numFmt: "dd mmm yyyy" },
      },
      ...(kind === "excuse"
        ? [
            { header: "Start time", key: "startTime", width: 13 },
            { header: "End time", key: "endTime", width: 13 },
            { header: "Minutes", key: "minutes", width: 12 },
          ]
        : [{ header: "Annual leave days", key: "annualDays", width: 18 }]),
      { header: "Status", key: "status", width: 15 },
      { header: "Approval stage", key: "stage", width: 20 },
      { header: "Queue", key: "queue", width: 16 },
      { header: "Supervisor", key: "supervisor", width: 27 },
      { header: "Reason", key: "reason", width: 42 },
      { header: "Notes", key: "notes", width: 38 },
    ];
    for (const report of reports)
      for (const r of report.requests.filter(
        (item) => item.requestKind === kind,
      )) {
        const mins = (t: string) =>
          Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
        sheet.addRow({
          employee: report.employee.displayName,
          department: report.employee.departmentName,
          id: r.id,
          submitted: riyadhTimestamp(r.submittedAt),
          category: r.leaveCategory ?? "",
          type: title(r.leaveType),
          start: new Date(`${r.startDate}T00:00:00Z`),
          end: new Date(`${r.endDate}T00:00:00Z`),
          startTime: r.startTime ?? "",
          endTime: r.endTime ?? "",
          minutes:
            r.startTime && r.endTime
              ? mins(r.endTime) - mins(r.startTime)
              : null,
          annualDays: r.annualLeaveDays,
          status: title(r.status),
          stage: title(r.workflowStage),
          queue: r.reviewLater ? "Review later" : "Main queue",
          supervisor:
            r.assignedManager?.displayName ?? r.supervisorEmail ?? "Unassigned",
          reason: r.reason,
          notes: r.notes,
        });
      }
    styleSheet(sheet);
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}

export async function buildEmployeeRequestsWorkbook(
  report: EmployeeRequestExport,
  generatedAt = new Date(),
): Promise<Uint8Array<ArrayBuffer>> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Leave and Excuse Calendar";
  workbook.created = generatedAt;
  const summary = workbook.addWorksheet("Employee summary");
  summary.columns = [
    { header: "Employee report", width: 38 },
    { header: "Details", width: 65 },
  ];
  summary.addRows([
    ["Employee", report.employee.displayName],
    ["Employee ID", report.employee.id],
    ["Email", report.employee.email ?? ""],
    ["Current department", report.employee.departmentName],
    ["Roster status", report.employee.isActive ? "Active" : "Archived"],
    ["Generated (Asia/Riyadh)", riyadhTimestamp(generatedAt)],
    [
      "Scope",
      "All dates and statuses, including Review later; requests linked to this employee ID.",
    ],
    ["Total requests", report.requests.length],
    [
      "Leave requests",
      report.requests.filter((r) => r.requestKind === "leave").length,
    ],
    [
      "Excuse requests",
      report.requests.filter((r) => r.requestKind === "excuse").length,
    ],
    ...["pending", "approved", "rejected", "cancelled"].map((status) => [
      title(status),
      report.requests.filter((r) => r.status === status).length,
    ]),
    [
      "Annual leave days",
      "Scheduled workdays for the request's current approval cycle; not the employee's remaining balance.",
    ],
  ]);
  styleSheet(summary);

  for (const kind of ["leave", "excuse"] as const) {
    const sheet = workbook.addWorksheet(
      kind === "leave" ? "Leave requests" : "Excuse requests",
    );
    sheet.columns = [
      { header: "Request ID", key: "id", width: 38 },
      { header: "Submitted (Asia/Riyadh)", key: "submitted", width: 24 },
      { header: "Department at request", key: "department", width: 24 },
      { header: "Category", key: "category", width: 23 },
      { header: "Leave type", key: "type", width: 20 },
      {
        header: "Start date",
        key: "start",
        width: 15,
        style: { numFmt: "yyyy-mm-dd" },
      },
      {
        header: "End date",
        key: "end",
        width: 15,
        style: { numFmt: "yyyy-mm-dd" },
      },
      ...(kind === "excuse"
        ? [
            { header: "Start time", key: "startTime", width: 13 },
            { header: "End time", key: "endTime", width: 13 },
            { header: "Duration (minutes)", key: "minutes", width: 20 },
          ]
        : [
            {
              header: "Scheduled annual leave days",
              key: "annualDays",
              width: 23,
            },
          ]),
      { header: "Status", key: "status", width: 16 },
      { header: "Approval stage", key: "stage", width: 23 },
      { header: "Queue", key: "queue", width: 18 },
      { header: "Supervisor", key: "supervisor", width: 28 },
      { header: "Reason", key: "reason", width: 45 },
      { header: "Notes", key: "notes", width: 45 },
    ];
    for (const request of report.requests.filter(
      (r) => r.requestKind === kind,
    )) {
      const minutes = (time: string) =>
        Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
      // Strings stay strings in XLSX, including values beginning with =, +, - or @.
      // Never turn employee-entered content into formulas or hyperlinks.
      sheet.addRow({
        id: request.id,
        submitted: riyadhTimestamp(request.submittedAt),
        department: request.departmentName,
        category: request.leaveCategory ?? "",
        type: title(request.leaveType),
        start: new Date(`${request.startDate}T00:00:00Z`),
        end: new Date(`${request.endDate}T00:00:00Z`),
        startTime: request.startTime ?? "",
        endTime: request.endTime ?? "",
        minutes:
          request.startTime && request.endTime
            ? minutes(request.endTime) - minutes(request.startTime)
            : null,
        annualDays: request.annualLeaveDays,
        status: title(request.status),
        stage: title(request.workflowStage),
        queue: request.reviewLater ? "Review later" : "Main queue",
        supervisor:
          request.assignedManager?.displayName ??
          request.supervisorEmail ??
          "Unassigned",
        reason: request.reason,
        notes: request.notes,
      });
    }
    styleSheet(sheet);
  }
  return new Uint8Array(await workbook.xlsx.writeBuffer());
}
