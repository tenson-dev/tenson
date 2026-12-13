import { z } from "@hono/zod-openapi";
import { attachmentExampleRecordNoSchema, validationMessage } from "@workspace/shared";

import { attachmentItemSchema, candidateQuerySchema } from "../attachments/schema";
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

const changedFields = attachmentFields.partial();
export const updateAttachmentExampleSchema = changedFields
  .extend({
    expected: changedFields.describe(
      "Ordered file IDs when editing began, for each submitted field.",
    ),
  })
  .refine(
    ({ expected, ...fields }) =>
      Object.keys(fields).length > 0 &&
      Object.keys(fields).length === Object.keys(expected).length &&
      Object.keys(fields).every((name) => Object.hasOwn(expected, name)),
    validationMessage("validation.attachmentExpectedFields"),
  )
  .openapi("UpdateAttachmentExampleRequest");

export const recordNoParamSchema = z.object({
  recordNo: attachmentExampleRecordNoSchema,
});

const field = z.enum(
  Object.keys(attachmentExample.fields) as (keyof typeof attachmentExample.fields)[],
);

export const candidateParamSchema = z.object({ field });
export const exampleCandidateQuerySchema = candidateQuerySchema.extend({
  recordNo: attachmentExampleRecordNoSchema.optional(),
});

export const attachmentDownloadParamSchema = recordNoParamSchema.extend({
  field,
  fileId: z.coerce.number().int().positive(),
});

export const attachmentExampleSchema = z
  .object({
    id: z.number().int().positive(),
    recordNo: z.string(),
  })
  .openapi("AttachmentExample");

export const attachmentExampleDetailSchema = attachmentExampleSchema
  .extend({
    restrictedFields: z
      .array(field)
      .optional()
      .describe("Fields with incomplete results. Omit them when updating the record."),
    body: z.array(attachmentItemSchema),
    supplements: z.array(attachmentItemSchema),
  })
  .openapi("AttachmentExampleDetail");

export type CreateAttachmentExample = z.infer<typeof createAttachmentExampleSchema>;
export type UpdateAttachmentExample = z.infer<typeof updateAttachmentExampleSchema>;
export type ExampleCandidateQuery = z.infer<typeof exampleCandidateQuerySchema>;
