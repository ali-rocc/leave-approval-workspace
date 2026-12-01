import { describe, expect, it } from "vitest";

import {
  approvalActionInputSchema,
  workflowSettingsUpdateSchema,
} from "@/lib/domain/approval";

describe("three-stage approval inputs", () => {
  it("accepts explicit supervisor and HR confirmations", () => {
    expect(
      approvalActionInputSchema.parse({
        action: "approve",
        coverageConfirmed: true,
        version: 1,
      }),
    ).toMatchObject({ coverageConfirmed: true });
    expect(
      approvalActionInputSchema.parse({
        action: "approve",
        balanceVerified: true,
        version: 2,
      }),
    ).toMatchObject({ balanceVerified: true });
  });

  it("prevents browser settings from restoring the retired direct mode", () => {
    expect(
      workflowSettingsUpdateSchema.safeParse({
        approvalMode: "supervisor_then_director",
      }).success,
    ).toBe(true);
    expect(
      workflowSettingsUpdateSchema.safeParse({
        approvalMode: "manager_one_step",
      }).success,
    ).toBe(false);
  });
});
