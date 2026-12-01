import { describe, expect, it } from "vitest";

import {
  leaveRequestSubmissionSchema,
  validateLeaveTiming,
} from "./leave-request";

const validRequest = {
  externalRequestId: "sheet-1:responses:42",
  employeeName: "Sample Laboratory Alpha",
  employeeEmail: "Laboratory.Alpha@Example.Test",
  departmentCode: "it",
  leaveType: "full_day",
  startDate: "2026-08-10",
  endDate: "2026-08-14",
  startTime: null,
  endTime: null,
  reason: "Annual leave",
  notes: "",
  source: "google_forms",
  submittedAt: "2026-07-22T10:30:00+03:00",
} as const;

describe("leaveRequestSubmissionSchema", () => {
  it("normalizes email and submitted timestamp", () => {
    const parsed = leaveRequestSubmissionSchema.parse({
      ...validRequest,
      supervisorEmail: "Manager.Alpha@Example.Test",
    });

    expect(parsed.employeeEmail).toBe("laboratory.alpha@example.test");
    expect(parsed.supervisorEmail).toBe("manager.alpha@example.test");
    expect(parsed.submittedAt).toBe("2026-07-22T07:30:00.000Z");
  });

  it("rejects a status supplied by an intake source", () => {
    const result = leaveRequestSubmissionSchema.safeParse({
      ...validRequest,
      status: "approved",
    });

    expect(result.success).toBe(false);
  });

  it("rejects impossible dates and reverse ranges", () => {
    expect(
      leaveRequestSubmissionSchema.safeParse({
        ...validRequest,
        startDate: "2026-02-30",
      }).success,
    ).toBe(false);
    expect(
      leaveRequestSubmissionSchema.safeParse({
        ...validRequest,
        startDate: "2026-08-15",
        endDate: "2026-08-14",
      }).success,
    ).toBe(false);
  });

  it("rejects unsupported years and ranges longer than one year", () => {
    const oldYear = leaveRequestSubmissionSchema.safeParse({
      ...validRequest,
      endDate: "1999-12-31",
      startDate: "1999-12-31",
    });
    const oversized = leaveRequestSubmissionSchema.safeParse({
      ...validRequest,
      endDate: "2027-01-02",
      startDate: "2026-01-01",
    });

    expect(oldYear.success).toBe(false);
    expect(oversized.success).toBe(false);
    if (!oversized.success) {
      expect(oversized.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: "A request cannot span more than 366 calendar days",
            path: ["endDate"],
          }),
        ]),
      );
    }
  });

  it("rejects incomplete and cross-date timed permissions", () => {
    expect(
      leaveRequestSubmissionSchema.safeParse({
        ...validRequest,
        startTime: "09:00",
      }).success,
    ).toBe(false);
    expect(
      leaveRequestSubmissionSchema.safeParse({
        ...validRequest,
        startTime: "09:00",
        endTime: "10:00",
      }).success,
    ).toBe(false);
  });

  it.each([
    "javascript:alert(1)",
    "data:text/html,unsafe",
    "https://example.com/private-document.pdf",
    "https://drive.google.com.evil.example/private-document.pdf",
  ])("rejects a non-Google Drive document URL: %s", (documentUrl) => {
    expect(
      leaveRequestSubmissionSchema.safeParse({
        ...validRequest,
        documentUrl,
      }).success,
    ).toBe(false);
  });

  it.each([
    "https://drive.google.com/open?id=example",
    "https://docs.google.com/document/d/example/view",
  ])("accepts an HTTPS Google Drive document URL: %s", (documentUrl) => {
    expect(
      leaveRequestSubmissionSchema.safeParse({
        ...validRequest,
        documentUrl,
      }).success,
    ).toBe(true);
  });
});

describe("validateLeaveTiming", () => {
  it("enforces full-day and fixed-duration rules loaded from configuration", () => {
    const fullDayRequest = leaveRequestSubmissionSchema.parse(validRequest);
    const timedRequest = leaveRequestSubmissionSchema.parse({
      ...validRequest,
      leaveType: "one_hour",
      startDate: "2026-08-10",
      endDate: "2026-08-10",
      startTime: "09:00",
      endTime: "10:00",
    });

    expect(
      validateLeaveTiming(fullDayRequest, {
        timingMode: "full_day",
        durationMinutes: null,
      }),
    ).toEqual([]);
    expect(
      validateLeaveTiming(timedRequest, {
        timingMode: "timed",
        durationMinutes: 60,
      }),
    ).toEqual([]);
    expect(
      validateLeaveTiming(timedRequest, {
        timingMode: "timed",
        durationMinutes: 120,
      }),
    ).toHaveLength(1);
  });
});
