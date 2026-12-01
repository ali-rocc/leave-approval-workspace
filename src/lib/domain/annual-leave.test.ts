import { describe, expect, it } from "vitest";

import type { DoctorScheduleSetting } from "@/lib/domain/calendar";
import {
  annualLeaveAdjustmentInputSchema,
  annualLeaveBalanceQuerySchema,
  annualLeaveYear,
  calculateAnnualLeaveChargeDates,
  currentAnnualLeaveYear,
  groupAnnualLeaveChargeDatesByYear,
} from "@/lib/domain/annual-leave";

function doctorSchedule(
  overrides: Partial<DoctorScheduleSetting> = {},
): DoctorScheduleSetting {
  return {
    alternatingWeekAnchor: null,
    code: "sample_doctor",
    displayName: "Dr. Sample",
    entries: [
      {
        clinics: "Room 1",
        recurrence: "weekly",
        timeLabel: "09:00-17:00",
        weekday: 6,
      },
      {
        clinics: "Room 1",
        recurrence: "weekly",
        timeLabel: "09:00-17:00",
        weekday: 1,
      },
    ],
    sourceNote: "Synthetic test schedule",
    specialty: "General Dentistry",
    ...overrides,
  };
}

describe("annual leave charge-date calculation", () => {
  it("counts Saturday through Thursday and excludes Friday", () => {
    const result = calculateAnnualLeaveChargeDates({
      departmentCode: "nursing",
      startDate: "2026-07-25",
      endDate: "2026-08-01",
    });

    expect(result).toMatchObject({ kind: "ok" });
    if (result.kind !== "ok") return;
    expect(result.chargeDates.map(({ date }) => date)).toEqual([
      "2026-07-25",
      "2026-07-26",
      "2026-07-27",
      "2026-07-28",
      "2026-07-29",
      "2026-07-30",
      "2026-08-01",
    ]);
    expect(
      result.chargeDates.every(
        ({ countingMethod }) => countingMethod === "clinic_workweek",
      ),
    ).toBe(true);
  });

  it("splits a cross-year request by calendar year", () => {
    const result = calculateAnnualLeaveChargeDates({
      departmentCode: "reception",
      startDate: "2026-12-30",
      endDate: "2027-01-02",
    });

    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect(groupAnnualLeaveChargeDatesByYear(result.chargeDates)).toEqual([
      {
        chargeDays: 2,
        dates: [
          {
            countingMethod: "clinic_workweek",
            date: "2026-12-30",
            year: 2026,
          },
          {
            countingMethod: "clinic_workweek",
            date: "2026-12-31",
            year: 2026,
          },
        ],
        year: 2026,
      },
      {
        chargeDays: 1,
        dates: [
          {
            countingMethod: "clinic_workweek",
            date: "2027-01-02",
            year: 2027,
          },
        ],
        year: 2027,
      },
    ]);
  });

  it("counts only persisted doctor attendance dates", () => {
    const result = calculateAnnualLeaveChargeDates({
      departmentCode: "doctors",
      doctorSchedule: doctorSchedule(),
      startDate: "2026-07-25",
      endDate: "2026-08-01",
    });

    expect(result).toEqual({
      chargeDates: [
        {
          countingMethod: "doctor_schedule",
          date: "2026-07-25",
          year: 2026,
        },
        {
          countingMethod: "doctor_schedule",
          date: "2026-07-27",
          year: 2026,
        },
        {
          countingMethod: "doctor_schedule",
          date: "2026-08-01",
          year: 2026,
        },
      ],
      kind: "ok",
    });
  });

  it("honors alternating doctor weeks and never counts Friday", () => {
    const result = calculateAnnualLeaveChargeDates({
      departmentCode: "doctors",
      doctorSchedule: doctorSchedule({
        alternatingWeekAnchor: "2026-07-05",
        entries: [
          {
            clinics: "Room 2",
            recurrence: "alternating",
            timeLabel: null,
            weekday: 2,
          },
          {
            clinics: "Room 2",
            recurrence: "weekly",
            timeLabel: null,
            weekday: 5,
          },
        ],
      }),
      startDate: "2026-07-05",
      endDate: "2026-07-18",
    });

    expect(result).toEqual({
      chargeDates: [
        {
          countingMethod: "doctor_schedule",
          date: "2026-07-07",
          year: 2026,
        },
      ],
      kind: "ok",
    });
  });

  it("requires a persisted schedule for doctors", () => {
    expect(
      calculateAnnualLeaveChargeDates({
        departmentCode: "doctors",
        doctorSchedule: null,
        startDate: "2026-07-25",
        endDate: "2026-07-26",
      }),
    ).toEqual({ kind: "doctor_schedule_required" });
    expect(
      calculateAnnualLeaveChargeDates({
        departmentCode: "doctors",
        doctorSchedule: doctorSchedule({ entries: [] }),
        startDate: "2026-07-25",
        endDate: "2026-07-26",
      }),
    ).toEqual({ kind: "doctor_schedule_required" });
  });

  it("rejects invalid or reversed ISO ranges", () => {
    expect(() => annualLeaveYear("2026-02-30")).toThrow("Invalid ISO date");
    expect(() =>
      calculateAnnualLeaveChargeDates({
        departmentCode: "nursing",
        startDate: "2026-08-02",
        endDate: "2026-08-01",
      }),
    ).toThrow("endDate must be on or after startDate");
  });
});

describe("annual leave input schemas", () => {
  it("uses the Riyadh-local calendar year", () => {
    const newYearInRiyadh = new Date("2025-12-31T22:30:00.000Z");
    expect(currentAnnualLeaveYear(newYearInRiyadh)).toBe(2026);
    expect(annualLeaveBalanceQuerySchema.parse({ year: "2027" })).toEqual({
      year: 2027,
    });
  });

  it("requires a non-zero integer adjustment and an audit note", () => {
    expect(
      annualLeaveAdjustmentInputSchema.parse({
        daysDelta: 2,
        note: "Contract correction",
        version: 1,
        year: 2026,
      }),
    ).toEqual({
      daysDelta: 2,
      note: "Contract correction",
      version: 1,
      year: 2026,
    });
    expect(
      annualLeaveAdjustmentInputSchema.safeParse({
        daysDelta: 0,
        note: "No change",
        version: 1,
        year: 2026,
      }).success,
    ).toBe(false);
    expect(
      annualLeaveAdjustmentInputSchema.safeParse({
        daysDelta: 1,
        note: " ",
        version: 1,
        year: 2026,
      }).success,
    ).toBe(false);
  });
});
