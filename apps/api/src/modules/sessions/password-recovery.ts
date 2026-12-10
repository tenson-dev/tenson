import { REALTIME_EVENT_TYPES, SESSION_REVOKE_REASONS } from "@workspace/shared";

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
    async sendResetLink({ userId, email, token }) {
      const url = new URL("/reset-password", options.appUrl);
      // A fragment keeps the credential out of page requests, proxy logs and referrer headers.
      url.hash = new URLSearchParams({ token }).toString();
      // The public response must not depend on the latency of an external mail transport.
      void options.mail
        .sendMail({
          to: [email],
          subject: "TanStack Admin 密码重置",
          text: `请打开以下链接设置新密码：\n\n${url.href}\n\n链接在 ${PASSWORD_RESET_TTL_SECONDS / 60} 分钟内有效，只能使用一次。如果您没有申请重置，可以忽略此邮件。`,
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
