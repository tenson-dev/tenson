import { describe, expect, it } from "vitest";

import { renderNotificationEmail } from "../../../src/modules/notifications/email";

const input = {
  siteName: "Reports & <Ops>",
  appUrl: "https://admin.example.test",
  severity: "warning",
  title: "Webhook\r\nHealth",
  body: 'Name: <img src=x onerror="alert(1)"> & status',
  actionUrl: "/system/webhooks?view=health&filter=failed",
  occurredAt: new Date("2026-03-01T16:30:00Z"),
} as const;

describe("Notification email", () => {
  it.each([
    ["zh-CN", "Asia/Shanghai", "警告", "管理通知偏好", "2026年3月2日"],
    ["en-US", "America/New_York", "Warning", "Manage notification preferences", "Mar 1, 2026"],
    ["ja-JP", "Asia/Tokyo", "警告", "通知設定を管理", "2026/03/02"],
  ] as const)(
    "renders a localized, escaped multipart message in %s",
    (locale, timezone, severity, preferences, date) => {
      const mail = renderNotificationEmail({ ...input, locale, timezone });
      expect(mail.subject).not.toMatch(/[\r\n]/);
      expect(mail.subject).toContain("Webhook Health");
      for (const part of [mail.html, mail.text]) {
        expect(part).toContain(severity);
        expect(part).toContain(preferences);
        expect(part).toContain(date);
        expect(part).toContain(timezone);
        expect(part).toContain("https://admin.example.test/account?tab=notifications");
      }
      expect(mail.text).toContain(input.body);
      expect(mail.text).toContain(
        "https://admin.example.test/system/webhooks?view=health&filter=failed",
      );
      expect(mail.html).not.toContain("<img");
      expect(mail.html).toContain("Reports &amp; &lt;Ops&gt;");
      expect(mail.html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; status");
      expect(mail.html).toContain(
        'href="https://admin.example.test/system/webhooks?view=health&amp;filter=failed"',
      );
    },
  );

  it.each([
    "//evil.test",
    "https://evil.test",
    "/\\evil.test",
    "/foo/..//evil.test",
    "/foo\nbar",
    "javascript:alert(1)",
  ])("rejects unsafe actions %s", (actionUrl) => {
    expect(() =>
      renderNotificationEmail({ ...input, locale: "en-US", timezone: "UTC", actionUrl }),
    ).toThrow("Invalid notification action URL");
  });
});
