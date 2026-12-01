import { describe, expect, it, vi } from "vitest";
import { captureBatch, captureMessage } from "./supabase-test-mail-capture.mjs";

const job = {
  id: "f7082652-b0c6-4f89-b12e-1b5197ec07aa",
  leaseToken: "test-lease",
  eventType: "submission_staff_issue",
  recipientEmail: "director@real-company.example",
  recipientDisplayName: "Director <test>",
  subject: "Submission needs review",
  text: "Review the invalid email.",
  html: "<html><body><p>Review the invalid email.</p></body></html>",
};
describe("isolated Mailpit delivery", () => {
  it("rewrites every recipient and retains the intended recipient only as capture metadata", () => {
    const mail = captureMessage(job);
    expect(mail.To).toEqual([
      {
        Email: `capture+${job.id}@supabase-test.invalid`,
        Name: job.recipientDisplayName,
      },
    ]);
    expect(mail).not.toHaveProperty("Cc");
    expect(mail).not.toHaveProperty("Bcc");
    expect(mail.Headers["X-Original-To"]).toBe(job.recipientEmail);
    expect(mail.HTML).toContain("Director &lt;test&gt;");
    expect(mail.Headers["Message-ID"]).toBe(
      captureMessage(job).Headers["Message-ID"],
    );
  });
  it("claims locally, captures locally, and acknowledges only after storage", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ data: { jobs: [job] } }))
      .mockResolvedValueOnce(Response.json({ ID: "mailpit-message" }))
      .mockResolvedValueOnce(Response.json({ data: { acknowledged: true } }));
    expect(await captureBatch("test-secret", fetcher)).toBe(1);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "http://app:3000/api/v1/integrations/n8n/notifications/claim",
      "http://mailpit:8025/api/v1/send",
      `http://app:3000/api/v1/integrations/n8n/notifications/${job.id}/ack`,
    ]);
    expect(fetcher.mock.calls[1][1].headers).not.toHaveProperty(
      "Authorization",
    );
    expect(
      fetcher.mock.calls.every(([, init]) => init.redirect === "error"),
    ).toBe(true);
    expect(JSON.parse(fetcher.mock.calls[2][1].body).providerMessageId).toBe(
      "mailpit:mailpit-message",
    );
  });
  it("never marks a message sent when capture fails or returns no message ID", async () => {
    for (const response of [
      new Response(null, { status: 503 }),
      Response.json({}),
    ]) {
      const fetcher = vi
        .fn()
        .mockResolvedValueOnce(Response.json({ data: { jobs: [job] } }))
        .mockResolvedValueOnce(response);
      await expect(captureBatch("test-secret", fetcher)).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledTimes(2);
    }
  });
});
