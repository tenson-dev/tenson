import { z } from "zod";

import { AGENT_ATTACHMENT_MAX_FILES } from "./files";

export const agentAttachmentIds = z
  .array(z.int().positive())
  .min(1)
  .max(AGENT_ATTACHMENT_MAX_FILES)
  .refine((ids) => new Set(ids).size === ids.length);

export const documentProcessingMode = z.enum(["text", "table", "document"]);
export const messageAttachmentSchema = z.object({
  fileId: z.int().positive(),
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.int().positive(),
  kind: documentProcessingMode,
});
export type MessageAttachment = z.output<typeof messageAttachmentSchema>;

export const invalidAttachmentSchema = z.object({
  fileId: z.int().positive(),
  code: z.enum([
    "UNAVAILABLE",
    "SCAN_PENDING",
    "UNSUPPORTED_FORMAT",
    "SIZE_LIMIT",
    "ARCHIVE_SIZE_LIMIT",
    "ARCHIVE_ENTRY_LIMIT",
    "CELL_LIMIT",
    "CHARACTER_LIMIT",
    "INVALID_DOCUMENT",
  ]),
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

// Tool metadata is also reconstructed for the chat UI. Use coordinates
// only: names, sheet labels and cell contents require fresh authorization.
export const attachmentLocationSchema = z.object({
  status: z.enum(["read", "unavailable", "invalid", "limit"]),
  unit: z.enum(["file", "sheet", "row", "paragraph", "line", "page"]),
  messageId: z.string().optional(),
  fileIndex: z.int().positive().optional(),
  sheet: z.int().positive().optional(),
  positions: z.array(z.int().positive()).max(100),
  complete: z.boolean(),
  next: z.object({ position: z.int().positive(), offset: z.int().nonnegative() }).optional(),
});
export type AttachmentLocation = z.output<typeof attachmentLocationSchema>;
