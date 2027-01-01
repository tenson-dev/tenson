import { agentAutomationDeliverySchema, JOB_TRIGGER_TYPE_VALUES } from "@tenson/shared";
import { z } from "zod";

import { type createDomainEventBus, defineDomainEvent } from "./index";

const userId = z.strictObject({ id: z.string() });
const user = userId.extend({ username: z.string(), name: z.string(), deptId: z.int().nullable() });
const numericId = z.strictObject({ id: z.int() });
const role = numericId.extend({ code: z.string(), name: z.string() });
const department = numericId.extend({ name: z.string(), parentId: z.int().nullable() });

function core<const T extends string, S extends z.ZodType>(type: T, payloadSchema: S) {
  return defineDomainEvent({
    type,
    group: type.split(".")[0]!,
    payloadSchema,
    labelKey: `domainEvents.${type}.label`,
    descriptionKey: `domainEvents.${type}.description`,
  });
}

const publication = z.strictObject({
  definitionId: z.int(),
  slug: z.string(),
  versionNumber: z.int(),
  rolledBackFromVersion: z.int().nullable(),
  actorId: z.string(),
});
export const webhookHealthDegraded = defineDomainEvent({
  type: "webhook.health_degraded",
  group: "webhook",
  webhookSubscribable: false,
  labelKey: "webhookAlert.title",
  descriptionKey: "webhookAlert.description",
  payloadSchema: z.strictObject({
    subscriptionId: z.int(),
    name: z.string(),
    minutes: z.int(),
    total: z.int(),
    failed: z.int(),
    threshold: z.number(),
    cooldownSeconds: z.int().positive(),
    occurredAt: z.date(),
  }),
});

export const jobFailed = defineDomainEvent({
  type: "job.failed",
  group: "job",
  webhookSubscribable: false,
  labelKey: "jobFailureAlert.title",
  descriptionKey: "jobFailureAlert.description",
  payloadSchema: z.strictObject({
    jobId: z.int(),
    jobName: z.string(),
    jobGroup: z.string(),
    handlerKey: z.string(),
    triggerType: z.enum(JOB_TRIGGER_TYPE_VALUES),
    logId: z.int(),
    attemptsMade: z.int(),
    maxAttempts: z.int(),
    failedAt: z.iso.datetime(),
    errorMessage: z.string(),
    errorStack: z.string(),
  }),
});

const exportOutcome = {
  group: "export",
  webhookSubscribable: false,
  descriptionKey: "exportResult.description",
  payloadSchema: z.strictObject({
    id: z.int(),
    fileName: z.string(),
    createdBy: z.string(),
    occurredAt: z.date(),
  }),
} as const;

export const exportCompleted = defineDomainEvent({
  ...exportOutcome,
  type: "export.completed",
  labelKey: "exportResult.completedLabel",
});
export const exportFailed = defineDomainEvent({
  ...exportOutcome,
  type: "export.failed",
  labelKey: "exportResult.failedLabel",
});

export const approvalPending = defineDomainEvent({
  type: "approval.pending",
  group: "approval",
  webhookSubscribable: false,
  labelKey: "approvalPending.title",
  descriptionKey: "approvalPending.description",
  payloadSchema: z.strictObject({
    interruptId: z.string(),
    userId: z.string(),
    tool: z.string(),
    expiresAt: z.date(),
    actionUrl: z.string().optional(),
  }),
});

export const approvalOutcome = defineDomainEvent({
  type: "approval.outcome",
  group: "approval",
  webhookSubscribable: false,
  labelKey: "approvalOutcome.title",
  descriptionKey: "approvalOutcome.description",
  payloadSchema: z.strictObject({
    interruptId: z.string(),
    userId: z.string(),
    decision: z.enum(["approved", "rejected", "expired"]),
  }),
});

const automationEvent = {
  group: "agent",
  webhookSubscribable: false,
  descriptionKey: "automationResult.description",
} as const;
const automationIdentity = z.strictObject({
  userId: z.string(),
  automationId: z.int(),
  name: z.string(),
});
export const automationCompleted = defineDomainEvent({
  ...automationEvent,
  type: "agent.automation.completed",
  labelKey: "automationResult.completed",
  payloadSchema: automationIdentity.extend({
    runId: z.string(),
    summary: z.string(),
    delivery: agentAutomationDeliverySchema,
  }),
});

export const automationFailed = defineDomainEvent({
  ...automationEvent,
  type: "agent.automation.failed",
  labelKey: "automationResult.failed",
  payloadSchema: automationIdentity.extend({
    runId: z.string().optional(),
    reason: z.enum([
      "automations.accessLost",
      "automations.agentQuota",
      "errors.chatPaused",
      "errors.chatUnconfigured",
      "automations.agentFailed",
    ]),
  }),
});
export const automationPaused = defineDomainEvent({
  ...automationEvent,
  type: "agent.automation.paused",
  labelKey: "automationResult.paused",
  payloadSchema: automationIdentity.extend({
    reason: z.enum(["automations.accessLost", "automations.failureLimit"]),
  }),
});

export const coreDomainEvents = [
  automationFailed,
  automationPaused,
  automationCompleted,
  approvalOutcome,
  approvalPending,
  exportCompleted,
  exportFailed,
  jobFailed,
  webhookHealthDegraded,
  core("agent.definition.published", publication),
  core("agent.definition.rolled_back", publication),
  core("user.created", user),
  core("user.updated", user),
  core("user.status_changed", userId.extend({ username: z.string(), banned: z.boolean() })),
  core("user.deleted", userId),
  core("role.created", role),
  core("role.updated", role),
  core("role.deleted", numericId),
  core("department.created", department),
  core("department.updated", department),
  core("department.deleted", numericId),
  core("notice.published", numericId.extend({ title: z.string(), publicationNumber: z.int() })),
] as const;

export type CoreDomainEventBus = ReturnType<typeof createDomainEventBus<typeof coreDomainEvents>>;
