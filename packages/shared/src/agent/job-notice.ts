import { z } from "zod";

import { EMPTY_RICH_TEXT_DOC, type RichTextDoc, type RichTextNode } from "../rich-text";
import { NOTICE_TYPE_VALUES, NOTICE_TYPES } from "../system";

export const scheduledJobRunProposal = {
  name: "triggerScheduledJobRun",
  description:
    "Propose a single immediate manual run of an existing Scheduled Job for human review. Copy jobId and jobName from listScheduledJobs. Never claim execution before approval.",
  inputSchema: z.strictObject({
    jobId: z.int().positive(),
    jobName: z.string().trim().min(1).max(128),
    jobGroup: z.string().trim().min(1).max(50).optional(),
    handlerKey: z.string().trim().min(1).max(64).optional(),
    reason: z.string().trim().max(200).optional(),
  }),
} as const;

export const scheduledJobRunResultMetadataSchema = z.object({
  jobId: z.int().positive(),
  jobName: z.string(),
  bullJobId: z.string(),
  interruptId: z.string().optional(),
});

const noticeDraftFields = {
  title: z.string().trim().min(1).max(200),
  noticeType: z.enum(NOTICE_TYPE_VALUES),
  content: z.string().trim().min(1).max(10_000),
};

export const createNoticeDraftProposal = {
  name: "createNoticeDraft",
  description:
    "Propose creating a new Notice draft for human review. Notices created here stay in draft status and are never published automatically.",
  inputSchema: z.strictObject({
    title: noticeDraftFields.title,
    noticeType: noticeDraftFields.noticeType.default(NOTICE_TYPES.NOTICE),
    content: noticeDraftFields.content,
  }),
} as const;

export const updateNoticeDraftProposal = {
  name: "updateNoticeDraft",
  description:
    "Propose updating an existing draft or revoked Notice for human review. Copy noticeId, exact expectedUpdatedAt, and optional currentTitle, currentNoticeType, and currentContent from getNoticeDetail so the reviewer can inspect before/after changes. Published Notices cannot be edited.",
  inputSchema: z.strictObject({
    noticeId: z.int().positive(),
    expectedUpdatedAt: z.iso.datetime({ precision: 3 }),
    currentTitle: noticeDraftFields.title.optional(),
    currentNoticeType: noticeDraftFields.noticeType.optional(),
    currentContent: noticeDraftFields.content.optional(),
    ...noticeDraftFields,
  }),
} as const;

export const noticeDraftResultMetadataSchema = z.object({
  noticeId: z.int().positive(),
  title: z.string(),
  status: z.string(),
  interruptId: z.string().optional(),
});

export function plainTextToRichTextDoc(text: string): RichTextDoc {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return EMPTY_RICH_TEXT_DOC;
  const content: RichTextNode[] = normalized.split("\n").map((line) => {
    const trimmed = line.trim();
    return trimmed
      ? { type: "paragraph", content: [{ type: "text", text: trimmed }] }
      : { type: "paragraph" };
  });
  return { type: "doc", content };
}
