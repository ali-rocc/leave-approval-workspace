import { describe, expect, it } from "vitest";
import {
  changedSubmissionFields,
  correctionNote,
  submissionDraft,
} from "./editor-values";

describe("submission editor preserves original answers", () => {
  it("uses the source date order for ambiguous dates and accepts bilingual form types", () => {
    const current_values = {
      requestKind: "Excuse استئذانات",
      startDate: "04/05/2026",
      startTime: "2:30 PM",
      endTime: "16:00:00",
      submittedAt: "04/05/2026 15:02:12",
    };
    const dmy = submissionDraft({
      current_values,
      date_order: "DMY",
      request_kind: "excuse",
    });
    const mdy = submissionDraft({
      current_values,
      date_order: "MDY",
      request_kind: "excuse",
    });
    expect(dmy).toMatchObject({
      requestKind: "excuse",
      startDate: "2026-05-04",
      startTime: "14:30",
      endTime: "16:00",
    });
    expect(mdy.startDate).toBe("2026-04-05");
    expect(dmy.submittedAt).toBe(current_values.submittedAt);
    expect(changedSubmissionFields(dmy, dmy)).toEqual({});
    expect(
      changedSubmissionFields(dmy, {
        ...dmy,
        employeeEmail: "fixed@example.test",
      }),
    ).toEqual({ employeeEmail: "fixed@example.test" });
    expect(current_values.startDate).toBe("04/05/2026");
  });
  it("does not erase invalid answers when saving an unrelated correction", () => {
    const current_values = {
      startDate: "31/02/2026",
      startTime: "25:00",
      reason: "Old reason",
    };
    const draft = submissionDraft({
      current_values,
      date_order: "DMY",
      request_kind: "leave",
    });
    expect(draft.startDate).toBe("");
    expect(draft.startTime).toBe("");
    expect(
      changedSubmissionFields(draft, { ...draft, reason: "Fixed reason" }),
    ).toEqual({ reason: "Fixed reason" });
    expect(
      changedSubmissionFields(draft, { ...draft, startDate: "2026-02-28" }),
    ).toEqual({ startDate: "2026-02-28" });
  });
  it("retains intentional clearing and writes an understandable audit note", () => {
    const changes = changedSubmissionFields(
      { supervisorEmail: "wrong", employeeEmail: "bad" },
      { supervisorEmail: "", employeeEmail: "correct@example.test" },
    );
    expect(changes.supervisorEmail).toBe("");
    expect(correctionNote(changes, true)).toContain(
      "Verified the applicant's email address",
    );
    expect(correctionNote(changes, true)).toContain("Employee email");
  });
});
