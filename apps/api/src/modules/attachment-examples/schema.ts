import { z } from "@hono/zod-openapi";
import { attachmentExampleRecordNoSchema, validationMessage } from "@workspace/shared";

import { fileItemSchema } from "../storage/schema";
import { attachmentExample } from "./definition";

const fileIds = z.array(z.number().int().positive());
const attachmentFields = z.strictObject({
  body: fileIds.max(
    attachmentExample.fields.body.maxFiles,
    validationMessage("validation.attachmentExampleBodyMax"),
  ),
  supplements: fileIds.max(
    attachmentExample.fields.supplements.maxFiles,
    validationMessage("validation.attachmentExampleSupplementsMax"),
  ),
});

export const createAttachmentExampleSchema = attachmentFields
  .partial({ body: true })
  .extend({ recordNo: attachmentExampleRecordNoSchema })
  .openapi("CreateAttachmentExampleRequest");

export const updateAttachmentExampleSchema = attachmentFields
  .partial()
  .openapi("UpdateAttachmentExampleRequest");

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
    body: z.array(attachmentItemSchema),
    supplements: z.array(attachmentItemSchema),
  })
  .openapi("AttachmentExampleDetail");

export type CreateAttachmentExample = z.infer<typeof createAttachmentExampleSchema>;
export type UpdateAttachmentExample = z.infer<typeof updateAttachmentExampleSchema>;
