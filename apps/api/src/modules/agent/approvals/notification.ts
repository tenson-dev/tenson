import { redactChatText } from "@tenson/agent/server";
import { type Database, schema } from "@tenson/db";
import { PERMISSIONS, REALTIME_EVENT_TYPES } from "@tenson/shared";
import { and, eq, isNull } from "drizzle-orm";

import { DomainError } from "../../../lib/errors";
import { createApiTranslator, createApiFormatter } from "../../../lib/http/i18n";
import { approvalOutcome, approvalPending } from "../../domain-events/core";
import { defineNotification, defineNotificationTopic } from "../../notifications/registry";
import { automationUrl } from "../automations/notification";
import type { AgentConfig, AgentServices } from "../chat/runtime";
import { approvalCancellationKey, approvalInterruptId, awaitingDecision } from "./batch";
import { assertApprovalTool, checkApprover } from "./decision";

const { agentInterrupts: interrupts, agentThreads: threads } = schema;
export const pendingApprovalTopic = defineNotificationTopic({
  key: "approval.pending",
  group: "approval",
  labelKey: approvalPending.labelKey,
  descriptionKey: approvalPending.descriptionKey,
  defaultChannels: ["in_app", "email"],
});

function unnotifiedApproval(id: string) {
  return and(eq(interrupts.interruptId, id), awaitingDecision, isNull(interrupts.notifiedAt));
}

export function pendingApprovalNotification(db: Database) {
  return defineNotification({
    event: approvalPending,
    topicKey: pendingApprovalTopic.key,
    severity: "info",
    inAppMode: "live_signal",
    liveSignalEvent: { type: REALTIME_EVENT_TYPES.APPROVAL_CHANGED, payload: {} },
    recipients: ({ userId }) => [userId],
    cancellationKey: ({ interruptId }) => approvalCancellationKey(interruptId),
    receipt: {
      reference: ({ interruptId }) => interruptId,
      async record(tx, { reference }, { channel }) {
        // 每次提醒都有一条站内投递（含偏好跳过），用它在同一事务内领取审批。
        if (channel !== "in_app") return;
        const claimed = await tx
          .update(interrupts)
          .set({ notifiedAt: new Date() })
          .where(unnotifiedApproval(reference));
        if (!claimed.rowCount) throw new Error("Approval reminder no longer pending");
      },
    },
    async isCurrent(key) {
      return (
        (await db.$count(
          interrupts,
          and(eq(interrupts.interruptId, approvalInterruptId(key)), awaitingDecision),
        )) > 0
      );
    },
    render({ tool, expiresAt, actionUrl }, preferences) {
      const t = createApiTranslator(preferences.locale);
      return {
        title: t("automations.approvalTitle", { tool }),
        body: t("automations.approvalBody", {
          tool,
          time: createApiFormatter(preferences).dateTime(expiresAt, {
            dateStyle: "medium",
            timeStyle: "long",
          }),
        }),
        actionUrl,
      };
    },
  });
}

export const approvalOutcomeTopic = defineNotificationTopic({
  key: "approval.outcome",
  group: "approval",
  labelKey: approvalOutcome.labelKey,
  descriptionKey: approvalOutcome.descriptionKey,
  defaultChannels: ["in_app", "email"],
});

export const approvalOutcomeNotification = defineNotification({
  event: approvalOutcome,
  topicKey: approvalOutcomeTopic.key,
  severity: "info",
  inAppMode: "inbox",
  actionPermission: PERMISSIONS.AGENT_RUN_LIST,
  recipients: ({ userId }) => [userId],
  render({ decision, interruptId }, { locale }) {
    const t = createApiTranslator(locale);
    return {
      title: t(`approvalOutcome.${decision}`),
      body: t("approvalOutcome.body"),
      actionUrl: "/agent/runs?view=approvals&interruptId=" + encodeURIComponent(interruptId),
    };
  },
});

export type NotifyJob = { id: string };

export async function notifyApproval(
  runtime: AgentServices,
  config: AgentConfig,
  { id }: NotifyJob,
  signal: AbortSignal,
) {
  const { db } = runtime;
  const pending = unnotifiedApproval(id);
  const [owner] = await db
    .select({ userId: threads.userId })
    .from(interrupts)
    .innerJoin(threads, eq(threads.id, interrupts.threadId))
    .where(pending);
  if (!owner) return;
  signal.throwIfAborted();
  // An automation owner can decide without Agent Run list access. Use the same scope as the decision endpoint.
  let approval;
  try {
    approval = await db.transaction((tx) => checkApprover(tx, runtime, owner.userId, id));
    await assertApprovalTool(runtime, approval.row, config.mcpAllowedHosts);
  } catch (error) {
    if (error instanceof DomainError && (error.status === 403 || error.status === 404)) return;
    throw error;
  }
  const { row, actor } = approval;
  signal.throwIfAborted();
  await runtime.domainEventBus.publish(approvalPending.type, {
    interruptId: id,
    userId: row.userId,
    tool: redactChatText(row.interrupt.toolName!).slice(0, 120),
    expiresAt: row.interrupt.expiresAt!,
    actionUrl: row.rule
      ? actor.permissions.includes(PERMISSIONS.AGENT_AUTOMATION_LIST)
        ? automationUrl(row.rule.id, row.interrupt.runId)
        : undefined
      : "/agent/runs?view=approvals&interruptId=" + encodeURIComponent(id),
  });
  // 总线隔离订阅失败。仍在等待且未落库时，由原审批任务重试。
  if (await db.$count(interrupts, pending)) throw new Error("Approval reminder was not persisted");
}
