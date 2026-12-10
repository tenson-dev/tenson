import type { RegionalPreferences } from "@workspace/shared/i18n";

import { createApiFormatter, createApiTranslator } from "../../lib/i18n";
import type { MailNotificationAdapter } from "../../lib/mail";
import { logger } from "../../lib/observability";

export const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;

export function sendPasswordResetEmail(options: {
  appUrl: string;
  mail: MailNotificationAdapter;
  userId: string;
  email: string;
  token: string;
  expiresAt: Date;
  preferences: RegionalPreferences;
}) {
  const { appUrl, mail, userId, email, token, expiresAt, preferences } = options;
  const t = createApiTranslator(preferences.locale);
  const formattedExpiry = createApiFormatter(preferences).dateTime(expiresAt, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  const url = new URL("/reset-password", appUrl);
  // Fragments keep the credential out of page requests, proxy logs, and referrer headers.
  url.hash = new URLSearchParams({ token }).toString();
  void mail
    .sendMail({
      to: [email],
      subject: t("mail.resetSubject"),
      text: t("mail.resetBody", {
        url: url.href,
        expiresAt: formattedExpiry,
        timezone: preferences.timezone,
      }),
      sensitiveContent: true,
      context: { purpose: "password-reset", userId },
    })
    .catch(() => logger.error({ userId }, "Password reset mail transport rejected"));
}
