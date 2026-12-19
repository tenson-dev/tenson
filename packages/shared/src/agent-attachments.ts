import { z } from "zod";

import { AGENT_ATTACHMENT_MAX_FILES } from "./files";

export const agentAttachmentIds = z
  .array(z.int().positive())
  .min(1)
  .max(AGENT_ATTACHMENT_MAX_FILES)
  .refine((ids) => new Set(ids).size === ids.length);

export const messageAttachmentSchema = z.object({
  fileId: z.int().positive(),
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.int().positive(),
  kind: z.literal("text"),
});
export type MessageAttachment = z.output<typeof messageAttachmentSchema>;

export const invalidAttachmentSchema = z.object({
  fileId: z.int().positive(),
  code: z.enum(["UNAVAILABLE", "SCAN_PENDING", "UNSUPPORTED_FORMAT", "SIZE_LIMIT"]),
});
export type InvalidAttachment = z.output<typeof invalidAttachmentSchema>;

// The native chat stream is outside OpenAPI. Both ends allow only these
// machine-readable details alongside the localized HTTP error envelope.
export const chatRejectionSchema = z.union([
  z.object({
    reasonCode: z.literal("MESSAGE_ALREADY_COMMITTED"),
    messageId: z.uuidv4(),
    runId: z.string().min(1).max(128),
  }),
  z.object({
    reasonCode: z.enum(["MESSAGE_ID_CONFLICT", "THREAD_BUSY", "ATTACHMENT_BUDGET_EXCEEDED"]),
  }),
  z.object({
    invalidAttachments: z.array(invalidAttachmentSchema).min(1).max(AGENT_ATTACHMENT_MAX_FILES),
  }),
]);
export type ChatRejection = z.output<typeof chatRejectionSchema>;
