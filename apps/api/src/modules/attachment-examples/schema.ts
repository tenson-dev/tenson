import { z } from "@hono/zod-openapi";
import { attachmentExampleRecordNoSchema } from "@workspace/shared";

import { fileItemSchema } from "../storage/schema";
import { attachmentExample } from "./definition";

export const createAttachmentExampleSchema = z
  .strictObject({
    recordNo: attachmentExampleRecordNoSchema,
    supplements: z
      .array(z.number().int().positive())
      .max(attachmentExample.fields.supplements.maxFiles),
  })
  .openapi("CreateAttachmentExampleRequest");

export const recordNoParamSchema = z.object({
  recordNo: attachmentExampleRecordNoSchema,
});

export const attachmentDownloadParamSchema = recordNoParamSchema.extend({
  field: z.enum(Object.keys(attachmentExample.fields) as (keyof typeof attachmentExample.fields)[]),
  fileId: z.coerce.number().int().positive(),
});

export const attachmentExampleSchema = z
  .object({
    id: z.number().int().positive(),
    recordNo: z.string(),
  })
  .openapi("AttachmentExample");

const attachmentItemSchema = fileItemSchema
  .pick({
    id: true,
    originalName: true,
    mimeType: true,
    sizeBytes: true,
  })
  .openapi("AttachmentItem");

export const attachmentExampleDetailSchema = attachmentExampleSchema
  .extend({
    supplements: z.array(attachmentItemSchema),
  })
  .openapi("AttachmentExampleDetail");

export type CreateAttachmentExample = z.infer<typeof createAttachmentExampleSchema>;
