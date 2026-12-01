import { describe, expect, it } from "vitest";

import {
  currentRiyadhMonth,
  formatExcuseMinutes,
} from "@/app/excuse-balances/excuse-balance-workspace";

describe("excuse balance presentation helpers", () => {
  it("formats monthly minute balances without decimal hours", () => {
    expect(formatExcuseMinutes(240)).toBe("4h");
    expect(formatExcuseMinutes(90)).toBe("1h 30m");
    expect(formatExcuseMinutes(30)).toBe("30m");
    expect(formatExcuseMinutes(-60)).toBe("-1h");
    expect(formatExcuseMinutes(0)).toBe("0m");
  });

  it("selects the calendar month in Riyadh rather than the machine timezone", () => {
    expect(currentRiyadhMonth(new Date("2026-07-31T22:30:00.000Z"))).toBe(
      "2026-08",
    );
  });
});
