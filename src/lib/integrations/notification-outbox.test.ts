import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({ sql: vi.fn() }));

vi.mock("@/lib/database/postgres", () => ({
  getPostgresClient: () => mocks.sql,
}));

import { deriveEmailChangeToken } from "@/lib/auth/email-change-token";
import { claimNotificationJobs } from "@/lib/integrations/notification-outbox";

const secret = "notification-secret-with-more-than-thirty-two-bytes";
const requestId = "0a4d0a77-f936-46cb-a3cb-0cc7445b3ddd";
const userId = "sample-user";
const newEmail = "new-address@example.test";

function accountRow(
  eventType: "account_email_changed_alert" | "account_email_verification",
) {
  return {
    approval_cycle: null,
    department_name: null,
    decision_reason: null,
    email_change_new_email: newEmail,
    email_change_request_id: requestId,
    email_change_user_id: userId,
    employee_name: null,
    end_date: null,
    event_type: eventType,
    id: "aa5f2d45-2654-4bb1-ab73-c15f83f26063",
    leave_request_id: null,
    leave_type_name: null,
    lease_token: "f27f6b42-4fbb-4fa3-a166-242627d23f69",
    recipient_display_name: "Sample User",
    recipient_email:
      eventType === "account_email_verification"
        ? newEmail
        : "old-address@example.test",
    request_kind: null,
    request_version: null,
    start_date: null,
  };
}

function requestRow(input: {
  eventType: "director_review" | "manager_review";
  id: string;
  recipientDisplayName: string;
  recipientEmail: string;
}) {
  return {
    approval_cycle: 1,
    department_name: "Doctors & Specialists",
    decision_reason: null,
    email_change_new_email: null,
    email_change_request_id: null,
    email_change_user_id: null,
    employee_name: "Dr. Sample Alpha",
    end_date: "2026-08-03",
    event_type: input.eventType,
    id: input.id,
    leave_request_id: "request-1",
    leave_type_name: "Full-day leave",
    lease_token: "f27f6b42-4fbb-4fa3-a166-242627d23f69",
    recipient_display_name: input.recipientDisplayName,
    recipient_email: input.recipientEmail,
    request_kind: "leave",
    request_version: 1,
    start_date: "2026-08-01",
  };
}

function birthdayRow() {
  return {
    approval_cycle: null,
    department_name: null,
    decision_reason: null,
    email_change_new_email: null,
    email_change_request_id: null,
    email_change_user_id: null,
    employee_name: null,
    end_date: null,
    event_type: "employee_birthday",
    id: "44444444-4444-4444-8444-444444444444",
    leave_request_id: null,
    leave_type_name: null,
    lease_token: "f27f6b42-4fbb-4fa3-a166-242627d23f69",
    recipient_display_name: "Birthday Employee",
    recipient_email: "birthday@example.test",
    request_kind: null,
    request_version: null,
    start_date: null,
  };
}

describe("claimNotificationJobs account email delivery", () => {
  beforeEach(() => {
    mocks.sql.mockReset().mockResolvedValue([]);
  });

  it("derives a retry-stable token without returning derivation inputs", async () => {
    mocks.sql
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([accountRow("account_email_verification")]);

    const [job] = await claimNotificationJobs({
      emailChangeTokenSecret: secret,
      leaseSeconds: 300,
      limit: 10,
      workerId: "test-worker",
    });

    expect(job).toEqual({
      confirmationToken: deriveEmailChangeToken(
        { newEmail, requestId, userId },
        secret,
      ),
      eventType: "account_email_verification",
      id: "aa5f2d45-2654-4bb1-ab73-c15f83f26063",
      leaseToken: "f27f6b42-4fbb-4fa3-a166-242627d23f69",
      recipientDisplayName: "Sample User",
      recipientEmail: newEmail,
    });
    expect(job).not.toHaveProperty("emailChangeRequestId");
    expect(job).not.toHaveProperty("emailChangeUserId");
    expect(job).not.toHaveProperty("emailChangeNewEmail");
  });

  it("never derives or attaches a token to the former-address alert", async () => {
    mocks.sql
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([accountRow("account_email_changed_alert")]);

    const [job] = await claimNotificationJobs({
      emailChangeTokenSecret: secret,
      leaseSeconds: 300,
      limit: 10,
      workerId: "test-worker",
    });

    expect(job).toMatchObject({
      confirmationToken: null,
      eventType: "account_email_changed_alert",
      recipientEmail: "old-address@example.test",
    });
  });

  it("returns every claimed reviewer job with its database-selected recipient", async () => {
    mocks.sql.mockResolvedValueOnce([]).mockResolvedValueOnce([
      requestRow({
        eventType: "manager_review",
        id: "11111111-1111-4111-8111-111111111111",
        recipientDisplayName: "Sample Department Manager",
        recipientEmail: "manager@example.test",
      }),
      requestRow({
        eventType: "director_review",
        id: "22222222-2222-4222-8222-222222222222",
        recipientDisplayName: "Sample Director",
        recipientEmail: "director@example.test",
      }),
    ]);

    const jobs = await claimNotificationJobs({
      emailChangeTokenSecret: secret,
      leaseSeconds: 300,
      limit: 10,
      workerId: "test-worker",
    });

    expect(jobs).toHaveLength(2);
    expect(
      jobs.map(({ eventType, recipientEmail }) => ({
        eventType,
        recipientEmail,
      })),
    ).toEqual([
      {
        eventType: "manager_review",
        recipientEmail: "manager@example.test",
      },
      {
        eventType: "director_review",
        recipientEmail: "director@example.test",
      },
    ]);
  });

  it("maps an applicant decision and its immutable action reason", async () => {
    mocks.sql.mockResolvedValueOnce([]).mockResolvedValueOnce([
      {
        ...requestRow({
          eventType: "manager_review",
          id: "33333333-3333-4333-8333-333333333333",
          recipientDisplayName: "Sample Applicant",
          recipientEmail: "applicant@example.test",
        }),
        decision_reason: "Insufficient coverage",
        event_type: "employee_rejected",
      },
    ]);

    const [decision] = await claimNotificationJobs({
      emailChangeTokenSecret: secret,
      leaseSeconds: 300,
      limit: 10,
      workerId: "test-worker",
    });

    expect(decision).toMatchObject({
      decisionReason: "Insufficient coverage",
      eventType: "employee_rejected",
      recipientDisplayName: "Sample Applicant",
      recipientEmail: "applicant@example.test",
    });
  });

  it("maps a birthday greeting without request or birthdate fields", async () => {
    mocks.sql
      .mockResolvedValueOnce([{ enqueue_employee_birthday_notifications: 1 }])
      .mockResolvedValueOnce([birthdayRow()]);

    const [birthday] = await claimNotificationJobs({
      emailChangeTokenSecret: secret,
      leaseSeconds: 300,
      limit: 10,
      workerId: "test-worker",
    });

    expect(birthday).toEqual({
      eventType: "employee_birthday",
      id: "44444444-4444-4444-8444-444444444444",
      leaseToken: "f27f6b42-4fbb-4fa3-a166-242627d23f69",
      recipientDisplayName: "Birthday Employee",
      recipientEmail: "birthday@example.test",
    });
    expect(birthday).not.toHaveProperty("birthDate");
    expect(birthday).not.toHaveProperty("birthdayYear");
  });
});
