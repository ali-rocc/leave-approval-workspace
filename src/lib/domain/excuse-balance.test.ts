import { describe, expect, it } from "vitest";

import {
  currentExcuseBalanceMonth,
  excuseBalanceAdjustmentInputSchema,
  excuseBalanceMonthForDate,
  excuseBalanceQuerySchema,
} from "./excuse-balance";

describe("monthly excuse balances", () => {
  it("uses the Riyadh calendar month", () => {
    expect(currentExcuseBalanceMonth(new Date("2026-07-31T21:30:00Z"))).toBe(
      "2026-08",
    );
    expect(excuseBalanceMonthForDate("2026-12-31")).toBe("2026-12");
  });

  it("validates month queries and audited non-zero adjustments", () => {
    expect(excuseBalanceQuerySchema.parse({ month: "2026-08" })).toEqual({
      month: "2026-08",
    });
    expect(
      excuseBalanceAdjustmentInputSchema.parse({
        minutesDelta: 30,
        month: "2026-08",
        note: "Approved allowance correction",
        version: 1,
      }),
    ).toMatchObject({ minutesDelta: 30 });
    expect(
      excuseBalanceQuerySchema.safeParse({ month: "2026-13" }).success,
    ).toBe(false);
    expect(
      excuseBalanceAdjustmentInputSchema.safeParse({
        minutesDelta: 0,
        month: "2026-08",
        note: "No change",
        version: 1,
      }).success,
    ).toBe(false);
    expect(
      excuseBalanceAdjustmentInputSchema.safeParse({
        minutesDelta: 15,
        month: "2026-08",
        note: "Invalid increment",
        version: 1,
      }).success,
    ).toBe(false);
  });

  it("rejects impossible ISO dates", () => {
    expect(() => excuseBalanceMonthForDate("2026-02-30")).toThrow(
      "Invalid ISO date",
    );
  });
});
