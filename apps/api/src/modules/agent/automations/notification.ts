import { redactChatText } from "@tenson/agent/server";
import { schema } from "@tenson/db";
import { PERMISSIONS, type automationDeliveryResult } from "@tenson/shared";
import { eq, sql } from "drizzle-orm";
import type { z } from "zod";

import { createApiTranslator } from "../../../lib/http/i18n";
import { automationCompleted, automationFailed, automationPaused } from "../../domain-events/core";
import { defineNotification, defineNotificationTopic } from "../../notifications/registry";

export const automationTopic = defineNotificationTopic({
  key: "agent.automation",
  group: "agent",
  ownerOnly: true,
  labelKey: "automationResult.title",
  descriptionKey: "automationResult.description",
  defaultChannels: ["in_app", "email"],
});

export function automationUrl(id: number, runId?: string) {
  const query = new URLSearchParams({ automationId: String(id) });
  if (runId) query.set("runId", runId);
  return "/agent/automations?" + query.toString();
}

export const automationCompletedNotification = defineNotification({
  event: automationCompleted,
  topicKey: automationTopic.key,
  severity: "info",
  actionPermission: PERMISSIONS.AGENT_AUTOMATION_LIST,
  recipients: ({ userId }) => [userId],
  channelIntent({ delivery }) {
    const channels = [];
    if (delivery.notice?.enabled) channels.push("in_app");
    if (delivery.email?.enabled) channels.push("email");
    return channels;
  },
  render({ delivery, automationId, runId, name, summary }, { locale }) {
    return {
      title: redactChatText(delivery.notice?.title ?? name),
      emailSubject: redactChatText(delivery.email?.subject ?? name),
      body: summary || createApiTranslator(locale)("automations.agentCompleted"),
      actionUrl: automationUrl(automationId, runId),
    };
  },
  receipt: {
    reference: ({ runId }) => runId,
    async record(tx, { reference, locale }, delivery) {
      const channel = delivery.channel === "in_app" ? "notice" : "email";
      const t = createApiTranslator(locale);
      const result: z.output<typeof automationDeliveryResult> = { channel, status: "sent" };
      if (
        delivery.status === "skipped_preference" ||
        delivery.status === "skipped_quiet_hours" ||
        delivery.status === "cancelled"
      ) {
        result.status = "skipped";
      } else if (delivery.status !== "delivered") {
        result.status = "failed";
        result.error = t(
          delivery.status === "skipped_degraded"
            ? "automations.agentEmailUnavailable"
            : "automations.agentEmailFailed",
        );
      }
      // A successful replay replaces only the matching channel, preserving the other receipt.
      const runs = schema.agentRuns;
      await tx
        .update(runs)
        .set({
          details: sql`jsonb_set(${runs.details}, '{deliveryResults}', (
          select coalesce(jsonb_agg(item), '[]'::jsonb)
          from jsonb_array_elements(${runs.details}->'deliveryResults') item
          where item->>'channel' <> ${channel}
        ) || ${JSON.stringify([result])}::jsonb)`,
        })
        .where(eq(runs.runId, reference));
    },
  },
});

export const automationAlerts = [automationFailed, automationPaused].map((event) => {
  const failed = event.type === automationFailed.type;
  return defineNotification({
    event,
    topicKey: automationTopic.key,
    severity: failed ? "error" : "warning",
    actionPermission: PERMISSIONS.AGENT_AUTOMATION_LIST,
    requiredChannels: ["in_app"],
    recipients: ({ userId }) => [userId],
    render(data, { locale }) {
      const t = createApiTranslator(locale);
      return {
        title: t(failed ? "automationResult.failedTitle" : "automationResult.pausedTitle", {
          name: redactChatText(data.name),
        }),
        body: t(data.reason),
        actionUrl: automationUrl(data.automationId, "runId" in data ? data.runId : undefined),
      };
    },
  });
});
