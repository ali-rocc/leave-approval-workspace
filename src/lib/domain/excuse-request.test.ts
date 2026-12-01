import { describe, expect, it } from "vitest";

import {
  excuseDurationForType,
  excuseRequestSubmissionSchema,
} from "./excuse-request";

const validSubmission = {
  employeeEmail: "assistant.alpha@example.test",
  employeeName: "Sample Dental Assistant Alpha",
  documentUrl: "https://drive.google.com/file/d/sample/view",
  endDate: "2026-08-03",
  endTime: "09:30",
  externalRequestId: "google-forms-excuse:test-1",
  leaveCategory: "Excuse" as const,
  leaveType: "excuse_30_minutes" as const,
  notes: "",
  reason: "Medical appointment",
  replacementAvailability: "yes" as const,
  requestKind: "excuse" as const,
  source: "google_forms_excuse" as const,
  startDate: "2026-08-03",
  startTime: "09:00",
  submittedAt: "2026-08-01T12:00:00+03:00",
};

describe("excuse request submission", () => {
  it("accepts a normalized single-day excuse and normalizes its timestamp", () => {
    expect(excuseRequestSubmissionSchema.parse(validSubmission)).toMatchObject({
      endTime: "09:30",
      replacementAvailability: "yes",
      submittedAt: "2026-08-01T09:00:00.000Z",
    });
  });

  it("maps every fixed excuse type to its durable duration", () => {
    expect(excuseDurationForType("excuse_30_minutes")).toBe(30);
    expect(excuseDurationForType("excuse_60_minutes")).toBe(60);
    expect(excuseDurationForType("excuse_90_minutes")).toBe(90);
    expect(excuseDurationForType("excuse_120_minutes")).toBe(120);
  });

  it("rejects cross-day and duration-mismatched excuses", () => {
    const result = excuseRequestSubmissionSchema.safeParse({
      ...validSubmission,
      endDate: "2026-08-04",
      endTime: "09:45",
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: ["endDate"] }),
          expect.objectContaining({ path: ["endTime"] }),
        ]),
      );
    }
  });

  it("accepts only HTTPS Google Drive document links", () => {
    expect(
      excuseRequestSubmissionSchema.parse(validSubmission).documentUrl,
    ).toBe("https://drive.google.com/file/d/sample/view");
    expect(
      excuseRequestSubmissionSchema.safeParse({
        ...validSubmission,
        documentUrl: "https://drive.google.com.evil.example/file",
      }).success,
    ).toBe(false);
  });

  it("requires details only for Other replacement availability", () => {
    expect(
      excuseRequestSubmissionSchema.safeParse({
        ...validSubmission,
        replacementAvailability: "other",
      }).success,
    ).toBe(false);
    expect(
      excuseRequestSubmissionSchema.safeParse({
        ...validSubmission,
        replacementAvailability: "other",
        replacementDetails: "Coverage starts after 10:00",
      }).success,
    ).toBe(true);
    expect(
      excuseRequestSubmissionSchema.safeParse({
        ...validSubmission,
        replacementDetails: "Unexpected detail",
      }).success,
    ).toBe(false);
  });

  it("rejects unknown fields", () => {
    expect(
      excuseRequestSubmissionSchema.safeParse({
        ...validSubmission,
        status: "approved",
      }).success,
    ).toBe(false);
  });
});
