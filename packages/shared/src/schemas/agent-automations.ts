import { z } from "zod";

import { isTimeZone } from "../i18n";
import { validationMessage } from "../validation";

const titleMessage = validationMessage("validation.agentAutomationTitle");
const title = z
  .string()
  .trim()
  .min(1, titleMessage)
  .max(200, titleMessage)
  .regex(/^[^\r\n]+$/, titleMessage)
  .optional();
const slugMessage = validationMessage("validation.agentAutomationSlug");
const promptMessage = validationMessage("validation.agentAutomationPrompt");

export const agentAutomationDeliverySchema = z.strictObject({
  notice: z.strictObject({ enabled: z.boolean(), title }).optional(),
  email: z.strictObject({ enabled: z.boolean(), subject: title }).optional(),
});
export type AgentAutomationDelivery = z.output<typeof agentAutomationDeliverySchema>;
export const automationDeliveryResult = z.object({
  channel: z.enum(["notice", "email"]),
  status: z.enum(["sent", "failed", "skipped"]),
  error: z.string().optional(),
});
export const automationTriggerType = z.enum(["scheduled", "manual"]);
export const automationStatus = z.enum(["enabled", "paused"]);
export const automationTimezone = z
  .string()
  .refine(isTimeZone, validationMessage("validation.invalidTimeZone"));
export const automationCron = z
  .string()
  .trim()
  .min(1, validationMessage("validation.cronRequired"))
  .max(100, validationMessage("validation.cronMax"));
export const automationFields = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1, validationMessage("validation.jobNameRequired"))
    .max(100, validationMessage("validation.jobNameMax")),
  description: z.string().trim().max(1000).nullable(),
  timezone: automationTimezone,
  triggerType: z.enum(["cron", "once"]),
  runAt: z.iso.datetime({ offset: true }).nullable(),
  cronExpression: z.string().trim().max(100, validationMessage("validation.cronMax")),
  accessLevel: z.enum(["read_only", "confirm", "auto_write"]),
  carryLastResult: z.boolean(),
  approvalTimeoutMinutes: z.int().min(1).max(10080),
  delivery: agentAutomationDeliverySchema,
  status: automationStatus,
  timeoutMs: z.int().min(10000).max(1800000),
  overlapPolicy: z.literal("skip"),
  agentSlug: z
    .string(slugMessage)
    .max(64, slugMessage)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, slugMessage),
  prompt: z.string(promptMessage).trim().min(1, promptMessage).max(8000, promptMessage),
});
export const agentAutomationSchema = automationFields.extend({
  triggerType: automationFields.shape.triggerType.default("cron"),
  runAt: automationFields.shape.runAt.default(null),
  cronExpression: automationFields.shape.cronExpression.default(""),
  accessLevel: automationFields.shape.accessLevel.default("confirm"),
  carryLastResult: automationFields.shape.carryLastResult.default(false),
  approvalTimeoutMinutes: automationFields.shape.approvalTimeoutMinutes.default(1440),
  description: automationFields.shape.description.default(null),
  delivery: agentAutomationDeliverySchema.default({}),
  status: automationStatus.default("enabled"),
  timeoutMs: automationFields.shape.timeoutMs.default(300000),
  overlapPolicy: automationFields.shape.overlapPolicy.default("skip"),
});
export type AgentAutomationInput = z.output<typeof agentAutomationSchema>;

export const automationRunContext = z.object({
  automationName: z.string(),
  triggerType: automationTriggerType,
  skipDelivery: z.boolean(),
  timezone: z.string(),
  triggeredAt: z.iso.datetime(),
  lastSucceededAt: z.iso.datetime().nullable(),
});
export type AutomationRunContext = z.output<typeof automationRunContext>;

const fields = automationFields.shape;
export const createMyAutomationProposal = {
  name: "createMyAutomation",
  description:
    "Propose a personal Agent Automation for User confirmation. Call immediately once the task and schedule are clear using sensible defaults (read_only for briefing/read tasks, confirm for write tasks, noticeEnabled=true, browser time zone when supplied); only ask first if the task or schedule is missing. Use a future ISO instant with offset for once or a 5-field Cron expression for recurring schedules.",
  inputSchema: z.strictObject({
    name: fields.name,
    description: fields.description.optional(),
    agentSlug: fields.agentSlug.optional(),
    triggerType: fields.triggerType,
    cronExpression: automationCron.optional(),
    runAt: fields.runAt.unwrap().optional(),
    timezone: automationTimezone.optional(),
    prompt: fields.prompt,
    accessLevel: fields.accessLevel.optional(),
    carryLastResult: z.boolean().optional(),
    noticeEnabled: z.boolean().optional(),
    emailEnabled: z.boolean().optional(),
  }),
} as const;
export const updateMyAutomationStatusProposal = {
  name: "updateMyAutomationStatus",
  description:
    "Propose enabling or pausing an existing personal automation. Copy automationId and automationName from listMyAutomations.",
  inputSchema: z.strictObject({
    automationId: z.int().positive(),
    automationName: fields.name,
    status: automationStatus,
  }),
} as const;
export const automationToolResultMetadataSchema =
  updateMyAutomationStatusProposal.inputSchema.extend({ interruptId: z.string().optional() });
