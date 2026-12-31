import { JOB_TRIGGER_TYPES, REDACTED_VALUE } from "@tenson/shared";
import { describe, expect, it, vi } from "vitest";

import { createMailNotificationAdapter, parseEmailRecipients } from "../../../src/lib/infra/mail";
import {
  createJobFailureAlertHandler,
  formatJobFailureAlert,
} from "../../../src/modules/jobs/alerts";
import type { JobFinalFailureEvent } from "../../../src/modules/jobs/worker";

const SAMPLE_FAILURE_EVENT: JobFinalFailureEvent = {
  jobId: 42,
  jobName: "每日对账同步",
  jobGroup: "finance",
  handlerKey: "system.health-check",
  triggerType: JOB_TRIGGER_TYPES.SCHEDULED,
  logId: 108,
  attemptsMade: 3,
  maxAttempts: 3,
  failedAt: "2026-12-06T12:00:00.000Z",
  errorMessage: 'Database failed with password=raw-db-pass and {"api_key": "raw-api-key"}',
  errorStack: `Error: redis://:redis-secret@10.0.0.1:6379 failed\n${"x".repeat(6_000)}`,
};

describe("Spec 07-03 — Mail notification adapter & Scheduled Job failure alert formatting", () => {
  it("parses comma/semicolon-separated recipient lists and skips invalid entries", () => {
    expect(parseEmailRecipients(" ops@example.com, sre@example.com ; invalid, ,")).toEqual([
      "ops@example.com",
      "sre@example.com",
    ]);
  });

  it("degrades to structured log output when provider is none or credentials are missing", async () => {
    const logSpy = vi.fn();

    const noneAdapter = createMailNotificationAdapter(
      { provider: "none", from: "" },
      { logger: logSpy },
    );
    expect(noneAdapter.provider).toBe("log");
    expect(noneAdapter.degraded).toBe(true);

    const res1 = await noneAdapter.sendMail({
      to: ["ops@example.com"],
      subject: "测试告警",
      text: "hello",
    });
    expect(res1.degraded).toBe(true);
    expect(res1.delivered).toBe(false);
    expect(logSpy).toHaveBeenCalledTimes(1);

    const missingResend = createMailNotificationAdapter(
      { provider: "resend", from: "noreply@example.com", resendApiKey: "" },
      { logger: logSpy },
    );
    expect(missingResend.provider).toBe("log");
    expect(missingResend.degraded).toBe(true);
    expect(missingResend.degradedReason).toContain("RESEND_API_KEY");

    const missingSmtp = createMailNotificationAdapter(
      {
        provider: "smtp",
        from: "noreply@example.com",
        smtp: { host: "", port: 587, secure: false },
      },
      { logger: logSpy },
    );
    expect(missingSmtp.provider).toBe("log");
    expect(missingSmtp.degraded).toBe(true);
    expect(missingSmtp.degradedReason).toContain("SMTP_HOST");
  });

  it("masks recipients in degraded, failed and exception logs even when the provider echoes an address", async () => {
    const logs: unknown[] = [];
    const delivery = {
      to: ["alice+alert@example.com"],
      subject: "Private summary",
      text: "Private details",
      sensitiveContent: true,
    };
    const rejected = "Rejected: ALICE+alert@example.com";
    for (const provider of ["none", "resend", "smtp"] as const) {
      const transport = createMailNotificationAdapter(
        {
          provider,
          from: "mail@example.com",
          resendApiKey: "test",
          smtp: { host: "example.test", port: 587, secure: false },
        },
        {
          logger: (entry) => logs.push(entry),
          createResendClient: () => ({
            emails: { send: async () => ({ data: null, error: { message: rejected } }) },
          }),
          createSmtpTransport: () => ({
            sendMail: async () => {
              throw new Error(rejected);
            },
          }),
        },
      );
      const result = await transport.sendMail(delivery);
      expect(result.reason).not.toMatch(/alice/i);
    }
    expect(logs).toMatchObject(
      ["mail.degraded", "mail.send_failed", "mail.send_exception"].map((event) => ({
        event,
        to: ["a***@example.com"],
      })),
    );
    expect(JSON.stringify(logs)).not.toMatch(/alice|Private/i);
  });

  it("dispatches to Resend or SMTP transports when configured and isolates transport exceptions", async () => {
    const resendSend = vi.fn().mockResolvedValue({ data: { id: "re_123" }, error: null });
    const resendAdapter = createMailNotificationAdapter(
      { provider: "resend", from: "alerts@example.com", resendApiKey: "re_test_key" },
      { createResendClient: () => ({ emails: { send: resendSend } }) },
    );
    expect(resendAdapter.provider).toBe("resend");
    expect(resendAdapter.degraded).toBe(false);

    const sentResend = await resendAdapter.sendMail({
      to: ["ops@example.com"],
      subject: "Subject",
      text: "Body",
    });
    expect(sentResend).toEqual({
      delivered: true,
      provider: "resend",
      degraded: false,
      messageId: "re_123",
    });
    expect(resendSend.mock.calls[0]?.[0]).toMatchObject({ to: ["ops@example.com"] });

    const smtpSend = vi.fn().mockRejectedValue(new Error("SMTP auth failed password=smtp_pw_999"));
    const logSpy = vi.fn();
    const smtpAdapter = createMailNotificationAdapter(
      {
        provider: "smtp",
        from: "alerts@example.com",
        smtp: { host: "smtp.example.com", port: 587, secure: false, user: "u", pass: "p" },
      },
      { createSmtpTransport: () => ({ sendMail: smtpSend }), logger: logSpy },
    );
    expect(smtpAdapter.provider).toBe("smtp");

    const failedSmtp = await smtpAdapter.sendMail({
      to: ["ops@example.com"],
      subject: "Subject",
      text: "Body",
    });
    expect(failedSmtp.delivered).toBe(false);
    expect(failedSmtp.provider).toBe("smtp");
    expect(failedSmtp.reason).not.toContain("smtp_pw_999");
    expect(logSpy).toHaveBeenCalledTimes(1);

    // Bounded timeout protects Worker slots from hanging mail servers
    const hangingAdapter = createMailNotificationAdapter(
      {
        provider: "resend",
        from: "alerts@example.com",
        resendApiKey: "re_test_key",
        timeoutMs: 100,
      },
      {
        createResendClient: () => ({
          emails: { send: () => new Promise(() => undefined) },
        }),
        logger: logSpy,
      },
    );
    const timedOut = await hangingAdapter.sendMail({
      to: ["ops@example.com"],
      subject: "Hang test",
      text: "Body",
    });
    expect(timedOut.delivered).toBe(false);
    expect(timedOut.reason).toContain("超时");
  });

  it("formats sanitized and truncated Scheduled Job failure alerts, strips newlines from subject, and never throws", async () => {
    const formatted = formatJobFailureAlert({
      ...SAMPLE_FAILURE_EVENT,
      jobName: "每日对账\r\n注入标题",
    });
    expect(formatted.subject).not.toMatch(/[\r\n]/);
    expect(formatted.subject).toContain("每日对账 注入标题");
    expect(formatted.subject).toContain("#42");
    expect(formatted.text).toContain("finance");
    expect(formatted.text).toContain("system.health-check");
    expect(formatted.text).toContain("3/3");
    expect(formatted.text).toContain("#108");
    expect(formatted.text).not.toContain("raw-db-pass");
    expect(formatted.text).not.toContain("raw-api-key");
    expect(formatted.text).not.toContain("redis-secret");
    expect(formatted.text).toContain(REDACTED_VALUE);
    expect(formatted.text.length).toBeLessThan(3_500);

    const enqueue = vi.fn(async () => {});
    const handler = createJobFailureAlertHandler({
      enqueue,
      readPreferences: async () => ({ locale: "zh-CN", timezone: "Asia/Shanghai" }),
    });
    await expect(handler(SAMPLE_FAILURE_EVENT)).resolves.toBeUndefined();
    expect(enqueue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ context: { jobId: 42, logId: 108, attemptsMade: 3 } }),
      108,
    );
  });
  it.each([
    ["zh-CN", "Asia/Shanghai", "最终失败告警", "失败时间"],
    ["en-US", "America/New_York", "Scheduled job failed", "Failed at"],
    ["ja-JP", "Asia/Tokyo", "スケジュールジョブ失敗", "失敗日時"],
  ] as const)(
    "delivers alerts in System Setting preferences %s / %s",
    async (locale, timezone, subject, time) => {
      const wire = vi.fn(async () => {});
      const handle = createJobFailureAlertHandler({
        enqueue: wire,
        readPreferences: async () => ({ locale, timezone }),
      });
      await handle(SAMPLE_FAILURE_EVENT);
      expect(wire).toHaveBeenCalledWith(
        expect.objectContaining({
          subject: expect.stringContaining(subject),
          text: expect.stringContaining(time),
        }),
        108,
      );
      expect(JSON.stringify(wire.mock.calls)).toContain(timezone);
    },
  );
});
