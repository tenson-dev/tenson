import { REALTIME_EVENT_TYPES, SESSION_REVOKE_REASONS } from "@workspace/shared";

import { createApiFormatter, createApiTranslator } from "../../lib/i18n";
import type { MailNotificationAdapter } from "../../lib/mail";
import { logger } from "../../lib/observability";
import { recordAuditDiff } from "../../middlewares/audit";
import type { RealtimeEventHub } from "../events/hub";
import { PASSWORD_RESET_TTL_SECONDS, type PasswordRecoveryOptions } from "./engine";

export function createPasswordRecoveryOptions(options: {
  appUrl: string;
  mail: MailNotificationAdapter;
  eventHub: RealtimeEventHub;
}): PasswordRecoveryOptions {
  return {
    async sendResetLink({ userId, email, token, preferences }) {
      const t = createApiTranslator(preferences.locale);
      const expiresAt = createApiFormatter(preferences).dateTime(
        new Date(Date.now() + PASSWORD_RESET_TTL_SECONDS * 1000),
        { dateStyle: "medium", timeStyle: "short" },
      );
      const url = new URL("/reset-password", options.appUrl);
      // A fragment keeps the credential out of page requests, proxy logs and referrer headers.
      url.hash = new URLSearchParams({ token }).toString();
      // The public response must not depend on the latency of an external mail transport.
      void options.mail
        .sendMail({
          to: [email],
          subject: t("mail.resetSubject"),
          text: t("mail.resetBody", {
            url: url.href,
            expiresAt,
            timezone: preferences.timezone,
          }),
          sensitiveContent: true,
          context: { purpose: "password-reset", userId },
        })
        .catch(() => logger.error({ userId }, "Password reset mail transport rejected"));
    },

    async onPasswordReset(userId) {
      recordAuditDiff({ verifiedUserId: userId, meta: { allSessionsRevoked: true } });
      await options.eventHub.publishToUser(userId, {
        type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
        payload: {
          userId,
          reason: SESSION_REVOKE_REASONS.ALL_SESSIONS_REVOKED,
          messageKey: "sessionRevocation.passwordReset",
          revokedAt: new Date().toISOString(),
        },
      });
    },
  };
}
