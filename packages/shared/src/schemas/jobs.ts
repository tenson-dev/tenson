import { z } from "zod";

import { type ValidationKey, validationMessage } from "../validation";

export function createScheduledJobTextFields(nameRequired: ValidationKey) {
  return {
    name: z
      .string()
      .trim()
      .min(1, nameRequired)
      .max(100, validationMessage("validation.jobNameMax")),
    jobGroup: z
      .string()
      .trim()
      .min(1, validationMessage("validation.jobGroupRequired"))
      .max(50, validationMessage("validation.jobGroupMax")),
    cronExpression: z
      .string()
      .trim()
      .min(1, validationMessage("validation.cronRequired"))
      .max(100, validationMessage("validation.cronMax")),
  };
}

export const AGENT_JOB_HANDLER = "agent.run";
export const AGENT_JOB_EVENT = "agent.run.completed";

const recipientMessage = validationMessage("validation.agentJobRecipients");
const titleMessage = validationMessage("validation.agentJobTitle");
const title = z
  .string()
  .trim()
  .min(1, titleMessage)
  .max(200, titleMessage)
  .regex(/^[^\r\n]+$/, titleMessage)
  .optional();
const channel = { enabled: z.boolean().optional() };
const addressed = {
  ...channel,
  recipientUserIds: z
    .array(z.string().trim().min(1, recipientMessage).max(128, recipientMessage))
    .max(100, recipientMessage)
    .optional(),
};
function hasRecipients(value: z.output<z.ZodObject<typeof addressed>>) {
  return !value.enabled || Boolean(value.recipientUserIds?.length);
}
const recipientsRequired = { message: recipientMessage, path: ["recipientUserIds"] };
const slugMessage = validationMessage("validation.agentJobSlug");
const accountMessage = validationMessage("validation.agentJobAccount");
const promptMessage = validationMessage("validation.agentJobPrompt");

export const agentJobPayloadSchema = z.strictObject({
  agentSlug: z
    .string(slugMessage)
    .max(64, slugMessage)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, slugMessage),
  serviceAccountId: z.string(accountMessage).trim().min(1, accountMessage).max(128, accountMessage),
  prompt: z.string(promptMessage).trim().min(1, promptMessage).max(8000, promptMessage),
  delivery: z
    .strictObject({
      notice: z
        .strictObject({ ...addressed, title })
        .refine(hasRecipients, recipientsRequired)
        .optional(),
      email: z
        .strictObject({ ...addressed, subject: title })
        .refine(hasRecipients, recipientsRequired)
        .optional(),
      webhook: z
        .strictObject({
          ...channel,
          eventType: z
            .literal(AGENT_JOB_EVENT, validationMessage("validation.agentJobEvent"))
            .optional(),
        })
        .optional(),
    })
    .optional(),
});
export type AgentJobPayload = z.output<typeof agentJobPayloadSchema>;
