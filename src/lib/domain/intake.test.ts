import { describe, expect, it } from "vitest";
import productionLayout from "../../../n8n-local/fixtures/unified-production-layout.sample.json";
import {
  intakeEnvelopeSchema,
  projectFormValues,
  submissionActionSchema,
} from "./intake";
import {
  intakeDepartment,
  normalizeIntakeSubmission,
} from "./intake-normalization";

export const validExcuseFields = {
  requestKind: "Excuse",
  employeeName: "Sample Applicant",
  employeeEmail: "applicant@example.test",
  departmentCode: "nursing",
  startDate: "11/20/2026",
  startTime: "2:00 PM",
  endTime: "3:00 PM",
  duration: "1 hour",
  replacementAvailability: "Yes",
  reason: "Personal appointment",
  submittedAt: "11/14/2026 10:15:30",
};
const normalize = (fields = validExcuseFields) =>
  normalizeIntakeSubmission(fields, {
    sourceKind: "unified",
    externalId: "test:1",
  });

describe("durable intake normalization", () => {
  it("accepts the bilingual production layout with both form branches present", () => {
    const normalizeRow = (row: Record<string, unknown>) =>
      normalizeIntakeSubmission(projectFormValues(row), {
        sourceKind: "unified",
        externalId: "production-layout:2",
      });
    const excuse = normalizeRow(productionLayout.excuse);
    expect(excuse.issues).toEqual([]);
    expect(excuse.payload).toMatchObject({
      requestKind: "excuse",
      departmentCode: "nursing",
      startDate: "2026-11-20",
      startTime: "14:00",
      endTime: "15:30",
      leaveType: "excuse_90_minutes",
      replacementAvailability: "yes",
      reason: "Synthetic excuse example",
      supervisorEmail: "supervisor@local.test",
      documentUrl: "https://drive.google.com/file/d/synthetic-excuse/view",
    });
    const leave = normalizeRow(productionLayout.leave);
    expect(leave.issues).toEqual([]);
    expect(leave.payload).toMatchObject({
      departmentCode: "nursing",
      startDate: "2026-11-20",
      endDate: "2026-11-21",
      startTime: null,
      endTime: null,
      leaveCategory: "Sick Leave",
      reason: "Synthetic leave example",
      documentUrl: "https://drive.google.com/file/d/synthetic-first/view",
    });
  });
  it.each(["Yes نعم", "No لا"])(
    "accepts the bilingual replacement option %s",
    (replacementAvailability) => {
      expect(
        normalize({ ...validExcuseFields, replacementAvailability }).issues,
      ).toEqual([]);
    },
  );
  it("keeps invalid answers in the production layout for review", () => {
    const fields = projectFormValues(productionLayout.excuse);
    fields.endTime = "not a time";
    const envelope = intakeEnvelopeSchema.parse({
      sourceId: "form",
      rowNumber: 2,
      fields,
    });
    expect(envelope.fields.endTime).toBe("not a time");
    const result = normalizeIntakeSubmission(envelope.fields, {
      sourceKind: "unified",
      externalId: "form:2",
    });
    expect(result.payload).toBeNull();
    expect(result.issues).toEqual([
      expect.objectContaining({ field: "endTime", category: "applicant" }),
    ]);
  });
  it("preserves production administrator and call center department routing", () => {
    expect(intakeDepartment({ departmentCode: "Administrator" })).toBe(
      "reception",
    );
    expect(intakeDepartment({ jobTitle: "Administrator إداري" })).toBe(
      "reception",
    );
    expect(intakeDepartment({ jobTitle: "Call Center" })).toBe("reception");
    expect(intakeDepartment({ jobTitle: "Dental Lab فني معمل" })).toBe(
      "laboratory",
    );
  });
  it("accepts compact duration choices and rejects unsafe document hosts", () => {
    expect(
      normalize({
        ...validExcuseFields,
        duration: "1 hour&30 minutes",
        endTime: "3:30 PM",
      }).issues,
    ).toEqual([]);
    const values = projectFormValues(productionLayout.leave);
    const result = normalizeIntakeSubmission(
      { ...values, documentUrl: "https://drive.google.com.evil.example/file" },
      { sourceKind: "unified", externalId: "form:3" },
    );
    expect(result.payload).toBeNull();
    expect(result.issues).toEqual([
      expect.objectContaining({ field: "documentUrl" }),
    ]);
  });
  it("keeps only permitted fields, preserving invalid answers for review", () => {
    const input = {
      "Employee Name الاسم": "Sample Applicant",
      "Employee Email": "wrong",
      "National/Iqama ID": "secret",
      "Start Date": "",
      "Excuse Date": "11/20/2026",
    };
    expect(projectFormValues(input)).toEqual({
      employeeName: "Sample Applicant",
      employeeEmail: "wrong",
      startDate: "11/20/2026",
    });
    expect(
      intakeEnvelopeSchema.parse({
        sourceId: "test",
        rowNumber: 2,
        fields: input,
      }).fields.employeeEmail,
    ).toBe("wrong");
  });
  it("projects file upload links from arrays and link objects", () => {
    expect(
      projectFormValues({
        "Upload your Documents": [
          { webViewLink: "https://drive.google.com/file/d/example/view" },
          { url: "https://docs.google.com/document/d/another" },
        ],
      }),
    ).toEqual({
      documentUrl:
        "https://drive.google.com/file/d/example/view, https://docs.google.com/document/d/another",
    });
  });
  it("normalizes Riyadh timestamps, dates and whole-minute times", () => {
    const result = normalize();
    expect(result.issues).toEqual([]);
    expect(result.payload).toMatchObject({
      requestKind: "excuse",
      startDate: "2026-11-20",
      startTime: "14:00",
      endTime: "15:00",
      leaveType: "excuse_60_minutes",
      submittedAt: "2026-11-14T07:15:30.000Z",
    });
  });
  it.each([
    ["DMY", "2026-12-01", "2026-12-02"],
    ["MDY", "2026-01-12", "2026-02-12"],
  ] as const)(
    "uses %s consistently for ambiguous dates and timestamps",
    (dateOrder, startDate, endDate) => {
      const result = normalizeIntakeSubmission(
        {
          ...validExcuseFields,
          requestKind: "Leave",
          leaveCategory: "Sick Leave",
          startDate: "01/12/2026",
          endDate: "02/12/2026",
          startTime: "",
          endTime: "",
          submittedAt: "01/12/2026 17:03:18",
        },
        { sourceKind: "unified", externalId: "date-order", dateOrder },
      );
      expect(result.issues).toEqual([]);
      expect(result.payload).toMatchObject({
        startDate,
        endDate,
        submittedAt: `${startDate}T14:03:18.000Z`,
      });
    },
  );
  it.each(["30/02/2026", "29/02/2026", "11/20/2026"])(
    "rejects invalid DMY date %s without switching to MDY",
    (startDate) => {
      const result = normalizeIntakeSubmission(
        { ...validExcuseFields, startDate, submittedAt: "16/11/2026 17:00:00" },
        {
          sourceKind: "unified",
          externalId: "invalid-dmy",
          dateOrder: "DMY",
        },
      );
      expect(result.payload).toBeNull();
      expect(result.issues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: "startDate" }),
        ]),
      );
    },
  );
  it("accepts day-first excuse dates, leap days and ISO dates", () => {
    for (const [startDate, expected] of [
      ["18/11/2026", "2026-11-18"],
      ["29/02/2028", "2028-02-29"],
      ["2026-12-01", "2026-12-01"],
    ] as const) {
      const result = normalizeIntakeSubmission(
        { ...validExcuseFields, startDate, submittedAt: "16/11/2026 17:03:18" },
        {
          sourceKind: "unified",
          externalId: "valid-dmy",
          dateOrder: "DMY",
        },
      );
      expect(result.issues).toEqual([]);
      expect(result.payload).toMatchObject({
        startDate: expected,
        endDate: expected,
        submittedAt: "2026-11-16T14:03:18.000Z",
      });
    }
  });
  it("collects invalid email, date and replacement issues together", () => {
    const result = normalize({
      ...validExcuseFields,
      employeeEmail: "wrong",
      startDate: "2/30/2026",
      replacementAvailability: "Alice will cover",
    });
    expect(result.payload).toBeNull();
    expect(result.issues.map((i) => i.field)).toEqual(
      expect.arrayContaining([
        "employeeEmail",
        "startDate",
        "replacementAvailability",
      ]),
    );
  });
  it("requires explicit Other and rejects duration/time mismatch", () => {
    expect(
      normalize({
        ...validExcuseFields,
        replacementAvailability: "Other: Alice will cover",
      }).issues,
    ).toEqual([]);
    expect(
      normalize({ ...validExcuseFields, replacementAvailability: "Other" })
        .issues,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: "replacementDetails" }),
      ]),
    );
    expect(
      normalize({ ...validExcuseFields, endTime: "3:30 PM" }).issues,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: "duration",
          message: expect.stringContaining("90 minutes"),
        }),
      ]),
    );
  });
  it("explains when excuse times are submitted in reverse order", () => {
    const result = normalize({
      ...validExcuseFields,
      startTime: "3:00 PM",
      endTime: "2:00 PM",
    });

    expect(result.payload).toBeNull();
    expect(result.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          field: "duration",
          message:
            "Time back (14:00) is earlier than Time out (15:00). These times are in reverse order; switch them if you meant a 60-minute excuse.",
        }),
        expect.objectContaining({
          field: "endTime",
          message: "Time in / end time: Time back must be later than Time out",
        }),
      ]),
    );
  });
  it("requires a version and audit note and disallows edits on dismiss", () => {
    expect(
      submissionActionSchema.safeParse({
        action: "retry",
        version: 1,
        note: "",
      }).success,
    ).toBe(false);
    expect(
      submissionActionSchema.safeParse({
        action: "dismiss",
        version: 1,
        note: "Duplicate",
        fields: { reason: "changed" },
      }).success,
    ).toBe(false);
    expect(
      submissionActionSchema.safeParse({
        action: "correct_retry",
        version: 1,
        note: "Confirmed with applicant",
        fields: { nationalId: "secret" },
      }).success,
    ).toBe(false);
  });
});
