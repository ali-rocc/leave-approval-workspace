import { afterEach, describe, expect, it, vi } from "vitest";

import {
  requiredApprovalConfirmation,
  requestPrimaryLabel,
  scheduleInitialRequestDetailLoad,
} from "@/app/requests/requests-client";

describe("request detail deep-link loading", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("still loads after React development mode cancels and replays the effect", async () => {
    vi.useFakeTimers();
    const loadDetail = vi.fn(async () => undefined);

    const cleanupFirstSetup = scheduleInitialRequestDetailLoad(
      "request-1",
      loadDetail,
    );
    cleanupFirstSetup();

    const cleanupReplayedSetup = scheduleInitialRequestDetailLoad(
      "request-1",
      loadDetail,
    );
    await vi.runAllTimersAsync();

    expect(loadDetail).toHaveBeenCalledOnce();
    expect(loadDetail).toHaveBeenCalledWith("request-1");
    cleanupReplayedSetup();
  });
});

describe("three-stage approval confirmations", () => {
  it("requires coverage confirmation from the Direct Supervisor", () => {
    expect(
      requiredApprovalConfirmation({
        action: "approve",
        userRole: "manager",
        workflowStage: "awaiting_supervisor",
      }),
    ).toBe("coverage");
  });

  it("requires balance verification from HR", () => {
    expect(
      requiredApprovalConfirmation({
        action: "approve",
        userRole: "hr_manager",
        workflowStage: "awaiting_hr",
      }),
    ).toBe("balance");
  });

  it("does not apply another stage's confirmation", () => {
    expect(
      requiredApprovalConfirmation({
        action: "approve",
        userRole: "hr_manager",
        workflowStage: "awaiting_supervisor",
      }),
    ).toBeNull();
    expect(
      requiredApprovalConfirmation({
        action: "reject",
        userRole: "manager",
        workflowStage: "awaiting_supervisor",
      }),
    ).toBeNull();
  });
});

describe("request category labels", () => {
  it("shows Sick Leave as the primary label instead of Full Day", () => {
    expect(
      requestPrimaryLabel({
        annualLeaveDays: null,
        endTime: null,
        leaveCategory: "Sick Leave",
        leaveCategoryCode: "sick_leave",
        requestKind: "leave",
        startTime: null,
      }),
    ).toBe("Sick Leave");
  });

  it("uses the canonical code for Annual Leave presentation", () => {
    expect(
      requestPrimaryLabel({
        annualLeaveDays: 3,
        endTime: null,
        leaveCategory: "Annual Leave",
        leaveCategoryCode: "annual_leave",
        requestKind: "leave",
        startTime: null,
      }),
    ).toBe("Annual Leave · 3 days");
  });
});
