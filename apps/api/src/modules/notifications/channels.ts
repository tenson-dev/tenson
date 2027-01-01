import { REALTIME_EVENT_TYPES } from "@tenson/shared";

import { maskMailAddress, type MailNotificationAdapter } from "../../lib/infra/mail";
import type { RealtimeEventHub } from "../events/hub";
import { formatNotificationEmail } from "./email";
import type { NotificationChannelAdapter } from "./registry";

export function inAppChannel(eventHub: RealtimeEventHub) {
  return {
    key: "in_app",
    labelKey: "notificationChannels.inApp",
    available: () => true,
    destination: ({ id }) => ({ address: id, masked: "" }),
    async send({ address, notificationId, topicKey, severity, title, silent = false }) {
      await eventHub.publishToUser(address, {
        type: REALTIME_EVENT_TYPES.NOTIFICATION_CREATED,
        payload: { notificationId: notificationId!, topicKey, severity, title, silent },
      });
      return { delivered: true };
    },
  } satisfies NotificationChannelAdapter;
}

export function emailChannel(
  mailer: () => MailNotificationAdapter | undefined,
  appUrl?: string,
): NotificationChannelAdapter {
  return {
    key: "email",
    labelKey: "notificationChannels.email",
    // Standalone Workers without APP_URL cannot create user links to the Admin origin;
    // external fallback alerts omit action and preference links so they only require a healthy mailer.
    available: (scope = "user") =>
      (scope === "external" || !!appUrl) && mailer()?.degraded === false,
    destination: ({ email }) => (email ? { address: email, masked: maskMailAddress(email) } : null),
    // 邮箱归属不区分大小写，投递仍使用派发时的原地址。
    ownsDestination: ({ email }, address) => email.toLowerCase() === address.toLowerCase(),
    format: (context, options) => {
      const mail = formatNotificationEmail({
        ...context,
        appUrl: options?.external ? undefined : appUrl,
      });
      return { title: mail.subject, body: mail.text, html: mail.html };
    },
    async send({ address, title, body, html }, signal) {
      return mailer()!.sendMail(
        { to: [address], subject: title, text: body, html, sensitiveContent: true },
        signal,
      );
    },
  };
}
