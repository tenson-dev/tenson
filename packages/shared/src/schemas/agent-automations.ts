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
  cronExpression: automationCron,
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
