import { z } from "zod";

import type { AgentSkillRef } from "./agent-skills";
import { AGENT_ATTACHMENT_HARD_MAX_FILES } from "./files";
import { validationMessage } from "./validation";

export const agentAttachmentIds = z
  .array(z.int().positive())
  .min(1)
  .max(AGENT_ATTACHMENT_HARD_MAX_FILES)
  .refine(
    (ids) => new Set(ids).size === ids.length,
    validationMessage("validation.attachmentDuplicate"),
  );

// Page context can change while a receipt is in flight. Only explicit choices
// are part of the submission. A null effort clears the model default, unlike omission.
export function attachmentSubmissionKey(
  content: string,
  attachmentIds: readonly number[],
  {
    skillName,
    modelId,
    reasoningEffort,
  }: { skillName?: AgentSkillRef; modelId?: string; reasoningEffort?: string | null },
) {
  return JSON.stringify([content, attachmentIds, { skillName, modelId, reasoningEffort }]);
}

const imageFacts = z.object({
  kind: z.literal("image"),
  width: z.int().positive(),
  height: z.int().positive(),
  frames: z.int().positive(),
  modelBytes: z.int().positive(),
});
const pdfFacts = z.object({
  kind: z.literal("pdf"),
  pages: z.int().positive(),
  textPages: z.array(z.int().positive()),
  textCharacters: z.int().nonnegative(),
});
const audioFacts = z.object({
  kind: z.literal("audio"),
  container: z.enum(["mp3", "wav", "mp4"]),
  audioTrack: z.string(),
  durationMs: z.int().positive(),
  audioOffsetMs: z.int().nonnegative(),
  audioDurationMs: z.int().positive(),
});
export const attachmentFactsSchema = z.discriminatedUnion("kind", [
  imageFacts,
  pdfFacts,
  audioFacts,
]);
export type AttachmentFacts = z.output<typeof attachmentFactsSchema>;

export const documentProcessingMode = z.enum(["text", "table", "document"]);
export const messageAttachmentSchema = z.object({
  fileId: z.int().positive(),
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.int().positive(),
  kind: z.enum([...documentProcessingMode.options, "image", "pdf", "audio"]),
});
export type MessageAttachment = z.output<typeof messageAttachmentSchema>;

// Only the authorized history response can contain short-lived preview data.
export const messageAttachmentViewSchema = messageAttachmentSchema.extend({
  previewUrl: z.url().optional(),
  expiresAt: z.iso.datetime().optional(),
  previewError: z.enum(["STORAGE_LIMIT", "PREVIEW_FAILED"]).optional(),
});
export type MessageAttachmentView = z.output<typeof messageAttachmentViewSchema>;

export const invalidAttachmentSchema = z.object({
  fileId: z.int().positive(),
  code: z.enum([
    "UNAVAILABLE",
    "SCAN_PENDING",
    "PROBE_PENDING",
    "PROBE_FAILED",
    "INVALID_IMAGE",
    "INVALID_MEDIA",
    "NO_AUDIO_TRACK",
    "DURATION_LIMIT",
    "TRANSCRIPTION_UNAVAILABLE",
    "PIXEL_LIMIT",
    "NO_TEXT_LAYER",
    "PAGE_LIMIT",
    "MODEL_UNSUPPORTED",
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
    reasonCode: z.enum([
      "MESSAGE_ID_CONFLICT",
      "THREAD_BUSY",
      "ATTACHMENT_BUDGET_EXCEEDED",
      "MODEL_OVERRIDE_DISABLED",
      "MODEL_OVERRIDE_INVALID",
      "REASONING_EFFORT_UNSUPPORTED",
      "APPROVAL_BOUNDARY_CONFLICT",
      "MESSAGE_NOT_FOUND",
      "NOT_LATEST_TURN",
      "SKILL_UNAVAILABLE",
    ]),
  }),
  z.object({
    invalidAttachments: z
      .array(invalidAttachmentSchema)
      .min(1)
      .max(AGENT_ATTACHMENT_HARD_MAX_FILES),
  }),
]);
export type ChatRejection = z.output<typeof chatRejectionSchema>;

// Tool metadata is also reconstructed for the chat UI. Use coordinates
// only: names, sheet labels and cell contents require fresh authorization.
export const attachmentLocationSchema = z.object({
  status: z.enum(["read", "unavailable", "invalid", "limit"]),
  unit: z.enum(["file", "sheet", "row", "paragraph", "line", "page", "time"]),
  timeRanges: z
    .array(z.object({ startMs: z.int().nonnegative(), endMs: z.int().positive() }))
    .max(10)
    .optional(),
  messageId: z.string().optional(),
  fileIndex: z.int().positive().optional(),
  sheet: z.int().positive().optional(),
  positions: z.array(z.int().positive()).max(100),
  complete: z.boolean(),
  next: z.object({ position: z.int().positive(), offset: z.int().nonnegative() }).optional(),
});
export type AttachmentLocation = z.output<typeof attachmentLocationSchema>;

export const transcriptionActivityType = "attachment.transcription";
export const transcriptionProgress = z.strictObject({
  stage: z.enum(["queued", "running", "completed", "failed", "cancelled", "timeout"]),
  fileIndex: z.int().positive(),
  completed: z.int().nonnegative(),
  total: z.int().positive(),
  code: z
    .enum(["TARGET_CHANGED", "ACCESS_REVOKED", "QUOTA_EXCEEDED", "TRANSCRIPTION_FAILED"])
    .optional(),
});
export type TranscriptionProgress = z.output<typeof transcriptionProgress>;
