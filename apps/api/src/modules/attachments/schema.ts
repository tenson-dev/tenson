import { z } from "@hono/zod-openapi";

import { fileItemSchema, listFilesQuerySchema } from "../storage/schema";

export const attachmentItemSchema = fileItemSchema
  .pick({
    id: true,
    originalName: true,
    mimeType: true,
    sizeBytes: true,
  })
  .openapi("AttachmentItem");

export const candidateQuerySchema = listFilesQuerySchema.pick({
  page: true,
  pageSize: true,
  keyword: true,
  fileType: true,
});

export const fileCandidateSchema = attachmentItemSchema
  .extend({
    uploaderName: z.string(),
    uploaderArchived: z.boolean(),
    createdAt: z.string(),
  })
  .openapi("FileCandidate");

export const fileCandidatesSchema = z
  .object({
    items: z.array(fileCandidateSchema),
    total: z.number().int().nonnegative(),
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
  })
  .openapi("FileCandidates");

export type CandidateQuery = z.infer<typeof candidateQuerySchema>;
