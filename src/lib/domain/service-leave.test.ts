import { describe, it, expect } from "vitest";
import {
  addDays,
  anniversary,
  allocateServiceDays,
  setupServiceLeaveSchema,
  type ServicePeriod,
  type ServiceProfile,
} from "./service-leave";
const profile: ServiceProfile = {
  commencement: "2026-03-15",
  employeeType: "new",
  probationEnd: addDays("2026-03-15", 180),
  probationAllowance: 5,
  version: 1,
};
const periods: ServicePeriod[] = [0, 1].map((i) => ({
  id: `p${i}`,
  contractId: "c",
  start: anniversary(profile.commencement, i),
  end: anniversary(profile.commencement, i + 1),
  entitlement: 21,
  available: 21,
  used: 0,
  borrowed: 0,
  adjustment: 0,
  pending: 0,
}));
const plan = (
  dates: string[],
  overrides: Partial<Parameters<typeof allocateServiceDays>[0]> = {},
) =>
  allocateServiceDays({
    dates,
    periods,
    profile,
    probationUsed: 0,
    ...overrides,
  });
describe("commencement-based leave allocation", () => {
  it("borrows four of a 25-day request from the second year", () => {
    const result = plan(
      Array.from({ length: 25 }, (_, i) => addDays("2026-10-01", i)),
    );
    expect(result.error).toBeNull();
    expect(result.allocations.filter((a) => a.periodId === "p0")).toHaveLength(
      21,
    );
    expect(result.allocations.filter((a) => a.borrowed)).toHaveLength(4);
  });
  it("enforces the combined probation cap despite a two-year contract", () => {
    expect(
      plan(["2026-04-01", "2026-04-02"], { probationUsed: 4 }).error,
    ).toContain("probation allowance");
  });
  it("uses leave dates, including the exact first day after probation", () => {
    expect(
      plan([addDays(profile.probationEnd!, -1)], { probationUsed: 5 }).error,
    ).not.toBeNull();
    expect(
      plan([profile.probationEnd!], { probationUsed: 5 }).error,
    ).toBeNull();
  });
  it("keeps five probation days inside the first 21", () => {
    const remaining = periods.map((p, i) => ({
      ...p,
      available: i === 0 ? 16 : 21,
    }));
    const result = plan(
      Array.from({ length: 20 }, (_, i) => addDays("2026-10-01", i)),
      { periods: remaining, probationUsed: 5 },
    );
    expect(result.allocations.filter((a) => a.borrowed)).toHaveLength(4);
  });
  it("cannot borrow from a separate renewed contract or a third year", () => {
    expect(
      plan(["2026-10-01"], {
        periods: periods.map((p, i) => ({
          ...p,
          available: i ? 21 : 0,
          contractId: String(i),
        })),
      }).error,
    ).not.toBeNull();
    expect(
      plan(["2027-10-01"], {
        periods: periods.map((p) => ({ ...p, available: 0 })),
      }).error,
    ).not.toBeNull();
  });
  it("splits anniversary-crossing leave by the date taken", () => {
    expect(
      plan(["2027-03-14", "2027-03-15"]).allocations.map((a) => a.periodId),
    ).toEqual(["p0", "p1"]);
  });
  it("does not silently spend expired unused days", () => {
    expect(
      plan(["2027-04-01"], {
        periods: periods.map((p, i) => ({ ...p, available: i ? 0 : 21 })),
      }).error,
    ).not.toBeNull();
  });
  it("handles leap anniversaries from the original commencement", () => {
    expect(anniversary("2024-02-29", 1)).toBe("2025-02-28");
    expect(anniversary("2024-02-29", 4)).toBe("2028-02-29");
  });
  it("rejects uncovered dates and misaligned contract starts", () => {
    expect(plan(["2028-03-15"]).error).toContain("No confirmed contract");
    expect(
      setupServiceLeaveSchema.safeParse({
        commencement: "2026-03-15",
        contractStart: "2026-04-01",
        contractYears: 1,
        entitlement: 21,
        openingRemaining: [21],
        employeeType: "existing",
        probationEnd: null,
        probationAllowance: 5,
        note: "Verified",
      }).success,
    ).toBe(false);
  });
});
