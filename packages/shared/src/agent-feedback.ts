import { z } from "zod";

import { validationMessage } from "./validation";

const id = z.string().trim().min(1).max(128);
export const feedbackTags = ["incorrect", "irrelevant", "incomplete", "other"] as const;
export const agentFeedbackSchema = z
  .strictObject({
    threadId: id,
    messageId: z.string().trim().min(1).max(256).optional(),
    runId: id.optional(),
    rating: z.enum(["up", "down"]),
    tags: z.array(z.enum(feedbackTags)).max(feedbackTags.length).optional(),
    comment: z.string().trim().max(500).optional(),
  })
  .refine((input) => input.messageId || input.runId, {
    path: ["messageId"],
    message: validationMessage("validation.feedbackTarget"),
  });
