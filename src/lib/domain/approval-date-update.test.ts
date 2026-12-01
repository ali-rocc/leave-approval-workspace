import { describe, expect, it } from "vitest";

import { leaveRequestDatesUpdateSchema } from "@/lib/domain/approval";

describe("leave request date update schema", () => {
  it("accepts a valid inclusive range and trims the required note", () => {
    expect(
      leaveRequestDatesUpdateSchema.parse({
        endDate: "2026-08-07",
        note: "  Employee returned early  ",
        startDate: "2026-08-01",
        version: 2,
      }),
    ).toEqual({
      endDate: "2026-08-07",
      note: "Employee returned early",
      startDate: "2026-08-01",
      version: 2,
    });
  });

  it.each([
    {
      endDate: "2026-08-01",
      note: "",
      startDate: "2026-08-01",
      version: 1,
    },
    {
      endDate: "2026-08-01",
      note: "Correction",
      startDate: "2026-08-02",
      version: 1,
    },
    {
      endDate: "2027-01-02",
      note: "Correction",
      startDate: "2026-01-01",
      version: 1,
    },
    {
      endDate: "2026-02-30",
      note: "Correction",
      startDate: "2026-02-01",
      version: 1,
    },
  ])("rejects invalid or unaudited corrections", (input) => {
    expect(leaveRequestDatesUpdateSchema.safeParse(input).success).toBe(false);
  });
});
