import type { Database } from "@tenson/db";
import { PERMISSIONS } from "@tenson/shared";

import { createApiTranslator } from "../../lib/http/i18n";
import { findActiveHumanUserIdsWithPermission } from "../authz/bindings";
import { webhookHealthDegraded } from "../domain-events/core";
import { defineNotification, defineNotificationTopic } from "../notifications/registry";

export const webhookHealthTopic = defineNotificationTopic({
  key: "ops.webhook_health",
  group: "ops",
  defaultChannels: ["in_app", "email"],
  labelKey: webhookHealthDegraded.labelKey,
  descriptionKey: webhookHealthDegraded.descriptionKey,
});

export function webhookHealthNotification(db: Database) {
  return defineNotification({
    event: webhookHealthDegraded,
    topicKey: webhookHealthTopic.key,
    severity: "warning",
    actionPermission: PERMISSIONS.SYSTEM_WEBHOOK_LIST,
    recipients: () => findActiveHumanUserIdsWithPermission(db, PERMISSIONS.SYSTEM_WEBHOOK_UPDATE),
    dedupeKey: ({ subscriptionId }) => String(subscriptionId),
    cooldownSeconds: ({ cooldownSeconds }) => cooldownSeconds,
    render(data, preferences) {
      const t = createApiTranslator(preferences.locale);
      return {
        title: t("webhookAlert.title"),
        body: t("webhookAlert.body", {
          name: data.name,
          minutes: data.minutes,
          total: data.total,
          failed: data.failed,
          threshold: data.threshold,
        }),
        occurredAt: data.occurredAt,
        actionUrl: "/system/webhooks",
      };
    },
  });
}
