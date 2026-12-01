import { describe, expect, it } from "vitest";

import {
  apiErrorCode,
  apiErrorMessage,
  parseManagerOptions,
  parseRequestDetailPayload,
  parseRequestListPayload,
  parseSessionPayload,
} from "@/lib/domain/approval-ui";

describe("approval UI response adapters", () => {
  it("parses the nested authenticated session response", () => {
    expect(
      parseSessionPayload({
        data: {
          session: {
            expiresAt: "2026-07-23T18:00:00.000Z",
            user: {
              id: "user-1",
              displayName: "Sample Director Alpha",
              email: "director@example.com",
              role: "director",
              isActive: true,
              mustChangePassword: false,
            },
          },
        },
      }),
    ).toEqual({
      expiresAt: "2026-07-23T18:00:00.000Z",
      user: {
        id: "user-1",
        name: "Sample Director Alpha",
        email: "director@example.com",
        role: "director",
        mustChangePassword: false,
      },
    });
  });

  it("maps backend workflow names and flags an unavailable manager", () => {
    const result = parseRequestListPayload({
      data: {
        total: 1,
        summary: {
          actionNeeded: 1,
          managerApproved: 0,
          pending: 1,
          approved: 4,
          rejected: 2,
          cancelled: 1,
          total: 8,
        },
        requests: [
          {
            id: "request-1",
            employeeName: "Dr. Example",
            departmentCode: "doctors",
            departmentName: "Doctors",
            leaveType: "Sick Leave",
            leaveCategory: "full_day",
            requestKind: "leave",
            startDate: "2026-07-25",
            endDate: "2026-07-25",
            startTime: null,
            endTime: null,
            status: "pending",
            approvalMode: "supervisor_then_director",
            decisionState: "awaiting_supervisor",
            workflowStage: "supervisor_review",
            approvalCycle: 1,
            version: 2,
            submittedAt: "2026-07-23T08:00:00.000Z",
            supervisorEmail: "manager@example.com",
            assignedManager: null,
            allowedActions: ["cancel"],
            canAssign: true,
          },
        ],
      },
    });

    expect(result.total).toBe(1);
    expect(result.summary).toEqual({
      actionNeeded: 1,
      hrApproved: 0,
      managerApproved: 0,
      supervisorApproved: 0,
      pending: 1,
      approved: 4,
      rejected: 2,
      cancelled: 1,
      total: 8,
    });
    expect(result.items[0]).toMatchObject({
      approvalMode: "supervisor_then_director",
      decisionState: "awaiting_supervisor",
      workflowStage: "unassigned",
      allowedActions: ["cancel"],
      requestKind: "leave",
    });
  });

  it("keeps supervisor and HR approval distinct from final director approval", () => {
    const supervisorApproved = parseRequestListPayload({
      data: {
        requests: [
          {
            id: "supervisor-approved",
            employeeName: "Employee",
            departmentCode: "doctors",
            status: "pending",
            approvalMode: "supervisor_then_director",
            decisionState: "supervisor_approved",
            workflowStage: "hr_review",
          },
        ],
      },
    });
    const hrApproved = parseRequestListPayload({
      data: {
        requests: [
          {
            id: "hr-approved",
            employeeName: "Employee",
            departmentCode: "doctors",
            status: "pending",
            approvalMode: "supervisor_then_director",
            decisionState: "hr_approved",
            workflowStage: "director_review",
          },
        ],
      },
    });
    const directorApproved = parseRequestListPayload({
      data: {
        requests: [
          {
            id: "director-approved",
            employeeName: "Employee",
            departmentCode: "doctors",
            status: "approved",
            approvalMode: "supervisor_then_director",
            decisionState: "director_approved",
            workflowStage: "complete",
          },
        ],
      },
    });

    expect(supervisorApproved.items[0]).toMatchObject({
      decisionState: "supervisor_approved",
      status: "pending",
      workflowStage: "awaiting_hr",
    });
    expect(supervisorApproved.summary.supervisorApproved).toBe(1);
    expect(supervisorApproved.summary.hrApproved).toBe(0);
    expect(hrApproved.items[0]).toMatchObject({
      decisionState: "hr_approved",
      status: "pending",
      workflowStage: "awaiting_director",
    });
    expect(hrApproved.summary.hrApproved).toBe(1);
    expect(directorApproved.items[0]).toMatchObject({
      decisionState: "director_approved",
      status: "approved",
      workflowStage: "completed",
    });
  });

  it("parses private detail and both audit event variants", () => {
    const result = parseRequestDetailPayload({
      data: {
        request: {
          id: "request-2",
          employeeName: "Sample Laboratory Alpha",
          employeeEmail: "laboratory.alpha@example.test",
          departmentCode: "laboratory",
          departmentName: "Dental Laboratory",
          leaveType: "Sick Leave",
          leaveCategory: "full_day",
          requestKind: "excuse",
          startDate: "2026-07-25",
          endDate: "2026-07-25",
          startTime: "09:00",
          endTime: "10:00",
          status: "approved",
          approvalMode: "supervisor_then_director",
          decisionState: "director_approved",
          workflowStage: "complete",
          approvalCycle: 1,
          version: 3,
          submittedAt: "2026-07-23T08:00:00.000Z",
          supervisorEmail: null,
          assignedManager: null,
          allowedActions: ["cancel"],
          canAssign: false,
          reason: "Treatment",
          notes: "",
          documentUrl: "https://drive.google.com/example",
          replacementAvailability: "other",
          replacementDetails: "Sample colleague covering reception.",
          annualLeaveDays: 3,
          annualLeaveWarning: true,
          excuseBalanceImpact: {
            adjustmentMinutes: 30,
            availableAfterApproval: 90,
            availableMinutes: 150,
            entitlementMinutes: 240,
            insufficient: false,
            month: "2026-07",
            pendingMinutes: 60,
            requestedMinutes: 60,
            usedMinutes: 120,
          },
          annualLeaveImpacts: [
            {
              year: 2026,
              chargeDays: 3,
              entitlementDays: 21,
              adjustmentDays: 1,
              usedDays: 7,
              pendingDays: 2,
              availableDays: 14,
              availableAfterApproval: 11,
              insufficient: false,
            },
          ],
          audit: [
            {
              id: "action-1",
              kind: "approval_action",
              action: "approve",
              approvalCycle: 1,
              stage: "supervisor_review",
              coverageConfirmed: true,
              balanceVerified: null,
              note: null,
              occurredAt: "2026-07-23T09:00:00.000Z",
              actor: {
                id: "manager-1",
                displayName: "Manager",
                email: "manager@example.com",
              },
              targetUser: null,
            },
            {
              id: "action-2",
              kind: "approval_action",
              action: "approve",
              approvalCycle: 1,
              stage: "hr_review",
              coverageConfirmed: null,
              balanceVerified: true,
              note: null,
              occurredAt: "2026-07-23T09:15:00.000Z",
              actor: {
                id: "hr-1",
                displayName: "HR Manager",
                email: "hr@example.com",
              },
              targetUser: null,
            },
            {
              id: "action-3",
              kind: "approval_action",
              action: "approve",
              approvalCycle: 1,
              stage: "director_review",
              coverageConfirmed: null,
              balanceVerified: null,
              note: null,
              occurredAt: "2026-07-23T09:30:00.000Z",
              actor: {
                id: "director-1",
                displayName: "Director",
                email: "director@example.com",
              },
              targetUser: null,
            },
            {
              id: "status-1",
              kind: "status_change",
              previousStatus: "pending",
              newStatus: "approved",
              note: null,
              occurredAt: "2026-07-23T09:00:00.000Z",
              actor: {
                id: "manager-1",
                displayName: "Manager",
                email: "manager@example.com",
              },
            },
            {
              id: "date-change-1",
              kind: "date_change",
              action: "edit_dates",
              approvalCycle: 2,
              previousStartDate: "2026-07-25",
              previousEndDate: "2026-08-25",
              newStartDate: "2026-07-25",
              newEndDate: "2026-08-01",
              note: "Employee returned earlier",
              occurredAt: "2026-07-24T09:00:00.000Z",
              actor: {
                id: "director-1",
                displayName: "Director",
                email: "director@example.com",
              },
            },
          ],
        },
      },
    });

    expect(result?.request).toMatchObject({
      employeeEmail: "laboratory.alpha@example.test",
      approvalMode: "supervisor_then_director",
      requestKind: "excuse",
      replacementAvailability: "other",
      replacementDetails: "Sample colleague covering reception.",
      annualLeaveDays: 3,
      annualLeaveWarning: true,
      excuseBalanceImpact: expect.objectContaining({
        availableAfterApproval: 90,
        month: "2026-07",
        requestedMinutes: 60,
      }),
      annualLeaveImpacts: [
        expect.objectContaining({
          year: 2026,
          chargeDays: 3,
          availableAfterApproval: 11,
          insufficient: false,
        }),
      ],
      workflowStage: "completed",
    });
    expect(result?.request.audit).toEqual([
      expect.objectContaining({
        action: "approve",
        balanceVerified: null,
        coverageConfirmed: true,
        cycle: 1,
        createdAt: "2026-07-23T09:00:00.000Z",
      }),
      expect.objectContaining({
        action: "approve",
        balanceVerified: true,
        coverageConfirmed: null,
        cycle: 1,
        createdAt: "2026-07-23T09:15:00.000Z",
        stage: "hr_review",
      }),
      expect.objectContaining({
        action: "approve",
        balanceVerified: null,
        coverageConfirmed: null,
        cycle: 1,
        createdAt: "2026-07-23T09:30:00.000Z",
        stage: "director_review",
      }),
      expect.objectContaining({
        action: "status_approved",
        cycle: null,
        createdAt: "2026-07-23T09:00:00.000Z",
      }),
      expect.objectContaining({
        action: "edit_dates",
        cycle: 2,
        previousEndDate: "2026-08-25",
        newEndDate: "2026-08-01",
        createdAt: "2026-07-24T09:00:00.000Z",
      }),
    ]);
  });

  it("parses snake-case annual leave impacts and defaults legacy requests", () => {
    const annual = parseRequestDetailPayload({
      data: {
        request: {
          id: "annual-1",
          employeeName: "Sample Employee",
          departmentCode: "reception",
          status: "pending",
          requestKind: "leave",
          annual_leave_days: 8,
          annual_leave_dates: ["2026-08-02", "not-a-date", "2026-08-03"],
          annual_leave_warning: true,
          can_edit_dates: true,
          annual_leave_impacts: [
            {
              year: 2026,
              charge_days: 8,
              entitlement_days: 21,
              adjustment_days: 0,
              used_days: 15,
              pending_days: 0,
              available_days: 6,
              available_after_approval: -2,
              insufficient: true,
            },
          ],
        },
      },
    });
    const legacy = parseRequestListPayload({
      data: {
        requests: [
          {
            id: "legacy-1",
            employeeName: "Legacy Employee",
            departmentCode: "reception",
            status: "pending",
          },
        ],
      },
    });

    expect(annual?.request).toMatchObject({
      annualLeaveDays: 8,
      annualLeaveDates: ["2026-08-02", "2026-08-03"],
      annualLeaveWarning: true,
      canEditDates: true,
      annualLeaveImpacts: [
        expect.objectContaining({
          availableAfterApproval: -2,
          chargeDays: 8,
          insufficient: true,
        }),
      ],
    });
    expect(legacy.items[0]).toMatchObject({
      annualLeaveDays: null,
      annualLeaveWarning: false,
    });
  });

  it("keeps legacy payloads classified as leave requests", () => {
    const result = parseRequestListPayload({
      data: {
        requests: [
          {
            id: "legacy-leave",
            employeeName: "Leave Employee",
            departmentCode: "reception",
            status: "pending",
            startTime: null,
            endTime: null,
          },
          {
            id: "legacy-excuse",
            employeeName: "Excuse Employee",
            departmentCode: "reception",
            status: "pending",
            startTime: "09:00",
            endTime: "10:00",
          },
        ],
      },
    });

    expect(result.items.map((request) => request.requestKind)).toEqual([
      "leave",
      "leave",
    ]);
  });

  it("returns only active manager assignment options", () => {
    expect(
      parseManagerOptions({
        data: {
          users: [
            {
              id: "manager-1",
              displayName: "Active Manager",
              email: "active@example.com",
              role: "manager",
              isActive: true,
            },
            {
              id: "manager-2",
              displayName: "Inactive Manager",
              email: "inactive@example.com",
              role: "manager",
              isActive: false,
            },
            {
              id: "director-1",
              displayName: "Director",
              email: "director@example.com",
              role: "director",
              isActive: true,
            },
          ],
        },
      }),
    ).toEqual([
      {
        id: "manager-1",
        name: "Active Manager",
        email: "active@example.com",
      },
    ]);
  });

  it("reads structured API errors", () => {
    const payload = {
      error: { code: "VERSION_CONFLICT", message: "Request changed" },
    };
    expect(apiErrorCode(payload)).toBe("VERSION_CONFLICT");
    expect(apiErrorMessage(payload)).toBe("Request changed");
  });
});
