import { z } from "@hono/zod-openapi";
import { validationMessage } from "@tenson/shared";
import {
  EMPTY_RICH_TEXT_DOC,
  NOTICE_STATUS_VALUES,
  NOTICE_TYPE_VALUES,
  type RichTextDoc,
  type RichTextNode,
} from "@tenson/shared";

import { paginationQueryFields, sortOrderSchema } from "../../lib/http/list-query";

export const richTextMarkSchema = z
  .object({
    type: z.string(),
    attrs: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi("RichTextMark");

export const richTextNodeSchema: z.ZodType<RichTextNode> = z
  .lazy(() =>
    z.object({
      type: z.string(),
      attrs: z.record(z.string(), z.unknown()).optional(),
      content: z.array(richTextNodeSchema).optional(),
      marks: z.array(richTextMarkSchema).optional(),
      text: z.string().optional(),
    }),
  )
  .openapi("RichTextNode");

export const richTextDocSchema: z.ZodType<RichTextDoc> = z
  .object({
    type: z.literal("doc"),
    content: z.array(richTextNodeSchema).optional(),
  })
  .openapi("RichTextDoc");

export const noticeItemSchema = z
  .object({
    id: z.number().int(),
    title: z.string(),
    noticeType: z.enum(NOTICE_TYPE_VALUES),
    content: richTextDocSchema,
    status: z.enum(NOTICE_STATUS_VALUES),
    publicationNumber: z.number().int().nonnegative(),
    publishedBy: z.string().nullable(),
    publishedByName: z.string().nullable(),
    publishedByArchived: z.boolean(),
    publishedAt: z.string().nullable(),
    revokedBy: z.string().nullable(),
    revokedByName: z.string().nullable(),
    revokedByArchived: z.boolean(),
    revokedAt: z.string().nullable(),
    createdBy: z.string().nullable(),
    createdByName: z.string().nullable(),
    createdByArchived: z.boolean(),
    readCount: z.number().int().nonnegative().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("NoticeItem");

const publicationNumberSchema = z.number().int().positive();

export const noticeInboxItemSchema = z
  .object({
    id: z.number().int(),
    title: z.string(),
    noticeType: z.enum(NOTICE_TYPE_VALUES),
    actionUrl: z.string().nullable(),
    excerpt: z.string(),
    publicationNumber: publicationNumberSchema,
    publishedAt: z.string().nullable(),
    publishedByName: z.string().nullable(),
    publishedByArchived: z.boolean(),
    isRead: z.boolean(),
    readAt: z.string().nullable(),
  })
  .openapi("NoticeInboxItem");

export const noticeInboxDetailSchema = z
  .object({
    id: z.number().int(),
    title: z.string(),
    noticeType: z.enum(NOTICE_TYPE_VALUES),
    content: richTextDocSchema,
    publicationNumber: publicationNumberSchema,
    publishedAt: z.string().nullable(),
    publishedByName: z.string().nullable(),
    publishedByArchived: z.boolean(),
    isRead: z.boolean(),
    readAt: z.string().nullable(),
  })
  .openapi("NoticeInboxDetail");

export const listNoticesQuerySchema = z.object({
  ...paginationQueryFields(),
  keyword: z.string().optional(),
  noticeType: z.enum(NOTICE_TYPE_VALUES).optional(),
  status: z.enum(NOTICE_STATUS_VALUES).optional(),
  sortBy: z.enum(["id", "title", "publishedAt", "createdAt", "updatedAt"]).default("updatedAt"),
  sortOrder: sortOrderSchema.default("desc"),
});

export const listNoticesResponseSchema = z
  .object({
    items: z.array(noticeItemSchema),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
  })
  .openapi("ListNoticesResponse");

export const listNoticeReadersQuerySchema = z.object({
  publicationNumber: z.coerce.number().int().positive(),
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(10),
});

export const noticeReaderSchema = z
  .object({
    userId: z.string(),
    username: z.string(),
    name: z.string(),
    userArchived: z.boolean(),
    readAt: z.string(),
  })
  .openapi("NoticeReader");

export const listNoticeReadersResponseSchema = z
  .object({
    publicationNumber: publicationNumberSchema,
    readCount: z.number().int().nonnegative().describe("All readers of this publication"),
    scopeLimited: z.boolean().describe("Whether User Data Scope limits the reader list"),
    items: z.array(noticeReaderSchema),
    total: z.number().int().nonnegative().describe("Readers visible to the requesting User"),
    page: z.number().int(),
    pageSize: z.number().int(),
  })
  .openapi("ListNoticeReadersResponse");

export const listInboxNoticesQuerySchema = z.object({
  ...paginationQueryFields(10),
  keyword: z.string().optional(),
  noticeType: z.enum(NOTICE_TYPE_VALUES).optional(),
  unreadOnly: z.enum(["true", "false"]).optional(),
});

export const listInboxNoticesResponseSchema = z
  .object({
    items: z.array(noticeInboxItemSchema),
    total: z.number().int(),
    unreadCount: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
  })
  .openapi("ListInboxNoticesResponse");

export const createNoticeBodySchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, validationMessage("validation.noticeTitleRequired"))
      .max(200, validationMessage("validation.noticeTitleMax")),
    noticeType: z.enum(NOTICE_TYPE_VALUES).default("notice"),
    content: richTextDocSchema.default(EMPTY_RICH_TEXT_DOC),
  })
  .openapi("CreateNoticeRequest");

export const updateNoticeBodySchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, validationMessage("validation.noticeTitleRequired"))
      .max(200, validationMessage("validation.noticeTitleMax"))
      .optional(),
    noticeType: z.enum(NOTICE_TYPE_VALUES).optional(),
    content: richTextDocSchema.optional(),
  })
  .refine(
    (value) =>
      value.title !== undefined || value.noticeType !== undefined || value.content !== undefined,
    { error: validationMessage("validation.noticeUpdateRequired") },
  )
  .openapi("UpdateNoticeRequest");

export const noticeIdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const markNoticeReadBodySchema = z
  .object({ publicationNumber: publicationNumberSchema })
  .openapi("MarkNoticeReadRequest");

export const noticeWriteQuerySchema = z.object({
  expectedUpdatedAt: z.iso.datetime({ precision: 3 }).openapi({
    description:
      "The exact updatedAt returned for the Notice being edited, published, revoked or deleted.",
  }),
});

export const markNoticeReadResponseSchema = z
  .object({
    noticeId: z.number().int(),
    publicationNumber: publicationNumberSchema,
    read: z.literal(true),
    readAt: z.string(),
    unreadCount: z.number().int(),
  })
  .openapi("MarkNoticeReadResponse");

export const deleteNoticeResponseSchema = z
  .object({
    deleted: z.literal(true),
    id: z.number().int(),
  })
  .openapi("DeleteNoticeResponse");

export type ListNoticeReadersInput = z.infer<typeof listNoticeReadersQuerySchema>;
export type ListNoticeReadersDto = z.infer<typeof listNoticeReadersResponseSchema>;
export type NoticeItemDto = z.infer<typeof noticeItemSchema>;
export type NoticeInboxItemDto = z.infer<typeof noticeInboxItemSchema>;
export type NoticeInboxDetailDto = z.infer<typeof noticeInboxDetailSchema>;
export type MarkNoticeReadDto = z.infer<typeof markNoticeReadResponseSchema>;
