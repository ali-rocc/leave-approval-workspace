import type { RequestSummary } from "./approval";

export interface EmployeeRequestExport {
  employee: {
    id: string;
    displayName: string;
    email: string | null;
    departmentName: string;
    isActive: boolean;
    annualLeaveAvailableDays?: number | null;
    annualLeavePendingDays?: number | null;
    annualLeaveYear?: number;
    contractCommencement?: string | null;
  };
  requests: Array<
    RequestSummary & {
      externalRequestId: string;
      employeeEmail: string;
      reason: string;
      notes: string;
    }
  >;
}
