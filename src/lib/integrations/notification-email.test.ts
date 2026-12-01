import { describe, expect, it } from "vitest";

import {
  type ClaimedNotificationData,
  renderNotificationEmail,
} from "@/lib/integrations/notification-email";

const job: ClaimedNotificationData = {
  approvalCycle: 1,
  departmentName: "Doctors & Specialists",
  employeeName: "Dr. Sample Alpha <test>",
  endDate: "2026-08-03",
  eventType: "manager_review",
  id: "9eb0ecbf-055e-46a1-91c7-d2486ef66225",
  leaveTypeName: "Full-day leave",
  leaveRequestId: "request with spaces",
  leaseToken: "11111111-1111-4111-8111-111111111111",
  recipientDisplayName: "Sample Manager Alpha",
  recipientEmail: "manager@example.com",
  requestKind: "leave",
  requestVersion: 1,
  startDate: "2026-08-01",
};

describe("renderNotificationEmail", () => {
  it("renders HR leave reminders with balances and an authenticated review link", () => {
    const email = renderNotificationEmail(
      {
        eventType: "annual_leave_reminder",
        id: "reminder",
        leaseToken: "lease",
        recipientDisplayName: "HR",
        recipientEmail: "hr@example.test",
        employeeId: "employee-1",
        employeeName: "Test <employee>",
        departmentName: "Reception",
        periodStart: "2026-03-15",
        anniversary: "2027-03-15",
        remaining: 8,
        pending: 2,
        approvedFuture: 3,
      },
      "http://127.0.0.1:3001",
    );
    expect(email.text).toContain(
      "Remaining days after approved commitments: 8",
    );
    expect(email.text).toContain("Pending request days (not deducted): 2");
    expect(email.html).toContain("Test &lt;employee&gt;");
    expect(email.approveUrl).toBeNull();
    expect(email.rejectUrl).toBeNull();
    expect(email.reviewUrl).toBe(
      "http://127.0.0.1:3001/annual-leave?employee=employee-1",
    );
  });
  it("keeps applicant correction mail free of staff-only errors and action links", () => {
    const email = renderNotificationEmail(
      {
        id: "issue-mail",
        leaseToken: "lease",
        submissionId: "receipt",
        eventType: "submission_applicant_issue",
        employeeName: "Sample <script>",
        recipientDisplayName: "Sample <script>",
        recipientEmail: "sample@example.test",
        issues: [
          {
            field: "employeeEmail",
            message: "Check <email>",
            category: "applicant",
          },
          {
            field: "$",
            message: "Staff-only configuration detail",
            category: "configuration",
          },
        ],
      },
      "https://app.example.test",
    );
    expect(email.text).toContain("Check <email>");
    expect(email.html).toContain("Check &lt;email&gt;");
    expect(email.html).not.toContain("<script>");
    expect(email.text).not.toContain("Staff-only");
    expect(email.reviewUrl).toBeNull();
    expect(email.approveUrl).toBeNull();
  });
  it("renders an age-free, non-actionable birthday greeting", () => {
    const email = renderNotificationEmail(
      {
        eventType: "employee_birthday",
        id: "44444444-4444-4444-8444-444444444444",
        leaseToken: "11111111-1111-4111-8111-111111111111",
        recipientDisplayName: "Birthday <Employee>",
        recipientEmail: "birthday@example.test",
      },
      "https://private-app-origin.example.test",
    );

    expect(email.subject).toBe("Happy Birthday from Leave Approval Workspace!");
    expect(email.html).toContain("Happy Birthday!");
    expect(email.html).toContain("Birthday &lt;Employee&gt;");
    expect(email.text).toContain("wonderful birthday");
    expect(email.approveUrl).toBeNull();
    expect(email.rejectUrl).toBeNull();
    expect(email.reviewUrl).toBeNull();
    expect(email.html).not.toContain("href=");
    for (const privateValue of [
      "birthday@example.test",
      "1990",
      "private-app-origin.example.test",
    ]) {
      expect(email.html).not.toContain(privateValue);
      expect(email.text).not.toContain(privateValue);
    }
  });

  it.each([
    ["employee_approved", "approved", "leave"],
    ["employee_rejected", "rejected", "leave"],
    ["employee_cancelled", "cancelled", "leave"],
    ["employee_approved", "approved", "excuse"],
    ["employee_rejected", "rejected", "excuse"],
    ["employee_cancelled", "cancelled", "excuse"],
  ] as const)(
    "renders a private applicant decision email for %s %s",
    (eventType, expectedStatus, requestKind) => {
      const decisionReason = "Coverage unavailable <today> & tomorrow";
      const email = renderNotificationEmail(
        {
          ...job,
          decisionReason,
          documentUrl: "https://drive.example.test/private-document",
          eventType,
          reason: "original private request reason",
          recipientDisplayName: "Applicant <One>",
          recipientEmail: "applicant@example.test",
          requestKind,
        } as ClaimedNotificationData & {
          documentUrl: string;
          reason: string;
        },
        "https://private-app-origin.example.test",
      );

      const requestLabel = requestKind === "excuse" ? "excuse" : "leave";
      expect(email.subject).toBe(
        `Your ${requestLabel} request was ${expectedStatus}`,
      );
      expect(email.html).toContain(`request was ${expectedStatus}`);
      expect(email.html).toContain("Applicant &lt;One&gt;");
      expect(email.html).toContain(
        "Coverage unavailable &lt;today&gt; &amp; tomorrow",
      );
      expect(email.text).toContain(decisionReason);
      expect(email.approveUrl).toBeNull();
      expect(email.rejectUrl).toBeNull();
      expect(email.reviewUrl).toBeNull();
      expect(email.html).not.toContain("href=");

      for (const privateValue of [
        "applicant@example.test",
        "original private request reason",
        "private-document",
        "private-app-origin.example.test",
      ]) {
        expect(email.html).not.toContain(privateValue);
        expect(email.text).not.toContain(privateValue);
      }
    },
  );

  it("gracefully explains an approval with no optional decision note", () => {
    const email = renderNotificationEmail(
      {
        ...job,
        decisionReason: null,
        eventType: "employee_approved",
        recipientDisplayName: "Sample Applicant",
        recipientEmail: "applicant@example.test",
      },
      "https://leave.example.test",
    );

    expect(email.html).toContain("No additional decision note was provided.");
    expect(email.text).toContain("No additional decision note was provided.");
  });

  it("renders a fragment-only one-time email confirmation link", () => {
    const token = "sensitive-token-sentinel_123";
    const email = renderNotificationEmail(
      {
        confirmationToken: token,
        eventType: "account_email_verification",
        id: "e771b92d-5e05-4282-b2e1-ef09508abf16",
        leaseToken: "11111111-1111-4111-8111-111111111111",
        recipientDisplayName: "Sample User <test>",
        recipientEmail: "new-address@example.test",
      },
      "https://leave.example.test",
    );

    expect(email.subject).toBe("Confirm your new sign-in email");
    expect(email.html).toContain("Sample User &lt;test&gt;");
    expect(email.html).toContain(
      `https://leave.example.test/confirm-email#token=${token}`,
    );
    expect(email.html).not.toContain("confirm-email?token=");
    expect(email.text).toContain(
      `https://leave.example.test/confirm-email#token=${token}`,
    );
    expect(email.text).toContain("use your current (old) sign-in email");
    expect(email.html).toContain("Review and confirm email change");
    expect(email).not.toHaveProperty("confirmationToken");
    expect(email).not.toHaveProperty("emailChangeRequestId");
    expect(email.approveUrl).toBeNull();
    expect(email.rejectUrl).toBeNull();
    expect(email.reviewUrl).toBeNull();
  });

  it("renders confirmation links on the configured LAN browser origin", () => {
    const token = "lan-token-sentinel_123";
    const email = renderNotificationEmail(
      {
        confirmationToken: token,
        eventType: "account_email_verification",
        id: "e771b92d-5e05-4282-b2e1-ef09508abf16",
        leaseToken: "11111111-1111-4111-8111-111111111111",
        recipientDisplayName: "Sample User",
        recipientEmail: "new-address@example.test",
      },
      "http://192.168.1.100:3000",
    );

    expect(email.html).toContain(
      `http://192.168.1.100:3000/confirm-email#token=${token}`,
    );
    expect(email.html).not.toContain("localhost");
    expect(email.html).not.toContain(`/confirm-email?token=${token}`);
  });

  it("renders a token-free security alert to the former address", () => {
    const email = renderNotificationEmail(
      {
        confirmationToken: null,
        eventType: "account_email_changed_alert",
        id: "0ddd8486-2860-46e9-b815-96240dd49368",
        leaseToken: "11111111-1111-4111-8111-111111111111",
        recipientDisplayName: "Sample User",
        recipientEmail: "old-address@example.test",
      },
      "https://leave.example.test",
    );

    expect(email.subject).toContain("Security alert");
    expect(email.html).toContain("sign-in email was changed");
    expect(email.text).toContain("revoke your sessions");
    expect(email.html).not.toContain("href=");
    expect(email.html).not.toContain("token");
    expect(email.text).not.toContain("token");
    expect(email).not.toHaveProperty("confirmationToken");
    expect(email).not.toHaveProperty("emailChangeRequestId");
  });

  it("refuses to render verification mail without a transient token", () => {
    expect(() =>
      renderNotificationEmail(
        {
          confirmationToken: null,
          eventType: "account_email_verification",
          id: "e771b92d-5e05-4282-b2e1-ef09508abf16",
          leaseToken: "11111111-1111-4111-8111-111111111111",
          recipientDisplayName: "Sample User",
          recipientEmail: "new-address@example.test",
        },
        "https://leave.example.test",
      ),
    ).toThrow("requires a token");
  });

  it("creates non-mutating authenticated review links for both intents", () => {
    const email = renderNotificationEmail(job, "https://leave.example.test");

    expect(email.approveUrl).toBe(
      "https://leave.example.test/requests?id=request+with+spaces&intent=approve",
    );
    expect(email.rejectUrl).toBe(
      "https://leave.example.test/requests?id=request+with+spaces&intent=reject",
    );
    expect(email.reviewUrl).toBe(
      "https://leave.example.test/requests?id=request+with+spaces",
    );
    expect(email.html).toContain("Dr. Sample Alpha &lt;test&gt;");
    expect(email.html).toContain("Doctors &amp; Specialists");
    expect(email.html).toContain("No decision is recorded");
  });

  it("uses review-only email for an unassigned request", () => {
    const email = renderNotificationEmail(
      { ...job, eventType: "unassigned_request" },
      "https://leave.example.test",
    );

    expect(email.approveUrl).toBeNull();
    expect(email.rejectUrl).toBeNull();
    expect(email.html).not.toContain("Review approval");
    expect(email.subject).toContain("needs a direct supervisor");
  });

  it("renders an actionable HR balance-review notification", () => {
    const email = renderNotificationEmail(
      { ...job, eventType: "hr_review", recipientDisplayName: "Sample HR" },
      "https://leave.example.test",
    );

    expect(email.subject).toContain("HR leave balance review needed");
    expect(email.html).toContain("ready for HR balance review");
    expect(email.approveUrl).toContain("intent=approve");
    expect(email.rejectUrl).toContain("intent=reject");
  });

  it("renders a non-actionable warning when an HR account is unavailable", () => {
    const email = renderNotificationEmail(
      { ...job, eventType: "unassigned_hr_review" },
      "https://leave.example.test",
    );

    expect(email.subject).toContain("waiting for an HR manager");
    expect(email.approveUrl).toBeNull();
    expect(email.rejectUrl).toBeNull();
    expect(email.html).toContain("Create or reactivate an HR Manager account");
  });

  it("notifies directors immediately while supervisor review is pending", () => {
    const email = renderNotificationEmail(
      {
        ...job,
        eventType: "director_submission_notice",
        employeeEmail: "private-employee@example.test",
        notes: "private note sentinel",
        reason: "private reason sentinel",
        documentUrl: "https://drive.example.test/private-document-sentinel",
      } as ClaimedNotificationData & {
        documentUrl: string;
        employeeEmail: string;
        notes: string;
        reason: string;
      },
      "https://leave.example.test",
    );

    expect(email.approveUrl).toBeNull();
    expect(email.rejectUrl).toBeNull();
    expect(email.subject).toBe(
      "New leave submitted - supervisor review pending: Dr. Sample Alpha <test>",
    );
    expect(email.html).toContain("supervisor review is pending");
    expect(email.html).toContain("Open the secure request details");
    expect(email.text).toContain("This is a notification only");
    expect(email.html).not.toContain("Review approval");
    expect(email.html).not.toContain("Review rejection");

    for (const privateValue of [
      "private-employee@example.test",
      "private note sentinel",
      "private reason sentinel",
      "private-document-sentinel",
      job.recipientEmail,
    ]) {
      expect(email.html).not.toContain(privateValue);
      expect(email.text).not.toContain(privateValue);
    }
  });

  it("labels timed excuse notifications without exposing private details", () => {
    const email = renderNotificationEmail(
      {
        ...job,
        leaveTypeName: "60-Minute Excuse",
        requestKind: "excuse",
      },
      "https://leave.example.test",
    );

    expect(email.subject).toContain("Direct supervisor review needed");
    expect(email.html).toContain("Excuse: 60-Minute Excuse");
    expect(email.text).toContain("Excuse: 60-Minute Excuse");
  });

  it.each([
    {
      expectedHeading: "Your leave request was received",
      expectedSubject: "Your leave request was received",
      leaveTypeName: "Private annual leave type sentinel",
      requestKind: "leave" as const,
    },
    {
      expectedHeading: "Your excuse request was received",
      expectedSubject: "Your excuse request was received",
      leaveTypeName: "Private 120-Minute Excuse sentinel",
      requestKind: "excuse" as const,
    },
  ])(
    "renders a private, non-actionable receipt: $expectedSubject",
    ({ expectedHeading, expectedSubject, leaveTypeName, requestKind }) => {
      const receiptInput = {
        ...job,
        departmentName: "Private Department Sentinel",
        documentUrl: "https://drive.example.test/private-document-sentinel",
        employeeEmail: "private-employee@example.test",
        eventType: "employee_receipt" as const,
        leaveTypeName,
        notes: "private note sentinel",
        reason: "private reason sentinel",
        recipientDisplayName: "Sample Employee",
        recipientEmail: "employee@example.test",
        replacementAvailability: "private replacement sentinel",
        requestKind,
        supervisorEmail: "private-supervisor@example.test",
      };

      const email = renderNotificationEmail(
        receiptInput,
        "https://private-app-origin.example.test",
      );

      expect(email.subject).toBe(expectedSubject);
      expect(email.html).toContain(expectedHeading);
      expect(email.text).toContain(expectedHeading);
      expect(email.html).toContain("sent it for review");
      expect(email.html).toContain("confirms submission only");
      expect(email.approveUrl).toBeNull();
      expect(email.rejectUrl).toBeNull();
      expect(email.reviewUrl).toBeNull();
      expect(email.html).not.toContain("href=");
      expect(email.html).not.toContain("Review approval");
      expect(email.html).not.toContain("Review rejection");

      for (const privateValue of [
        "Private Department Sentinel",
        "Dr. Sample Alpha",
        "Sample Employee",
        leaveTypeName,
        job.startDate,
        job.endDate,
        "private-employee@example.test",
        "private note sentinel",
        "private reason sentinel",
        "private replacement sentinel",
        "private-supervisor@example.test",
        "private-document-sentinel",
        "private-app-origin.example.test",
        receiptInput.recipientEmail,
      ]) {
        expect(email.html).not.toContain(privateValue);
        expect(email.text).not.toContain(privateValue);
      }

      expect(email).not.toHaveProperty("documentUrl");
      expect(email).not.toHaveProperty("employeeEmail");
      expect(email).not.toHaveProperty("notes");
      expect(email).not.toHaveProperty("reason");
      expect(email).not.toHaveProperty("replacementAvailability");
      expect(email).not.toHaveProperty("supervisorEmail");
    },
  );
});
