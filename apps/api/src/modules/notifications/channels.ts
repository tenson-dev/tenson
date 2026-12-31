import { REALTIME_EVENT_TYPES } from "@tenson/shared";

import { maskMailAddress, type MailNotificationAdapter } from "../../lib/infra/mail";
import type { RealtimeEventHub } from "../events/hub";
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
    // Standalone Workers without APP_URL cannot create links to the correct Admin origin.
    available: () => !!appUrl && mailer()?.degraded === false,
    destination: ({ email }) => (email ? { address: email, masked: maskMailAddress(email) } : null),
    async send({ address, title, body, html }, signal) {
      return mailer()!.sendMail(
        { to: [address], subject: title, text: body, html, sensitiveContent: true },
        signal,
      );
    },
  };
}
