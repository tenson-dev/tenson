import { z } from "@hono/zod-openapi";
import {
  configInputFields,
  createConfigKeySchema,
  optionalRemarkInputSchema,
} from "@tenson/shared";

import { paginationQueryFields, sortOrderSchema } from "../../lib/http/list-query";

export const configKeySchema = createConfigKeySchema("validation.configKeyFormat");

const systemConfigManagementFields = {
  isSensitive: z.boolean(),
  managedGroup: z.string().nullable(),
};

export const systemConfigValueShape = {
  configKey: z.string(),
  name: z.string(),
  configValue: z.string(),
  isBuiltin: z.boolean(),
};

export const systemConfigItemSchema = z
  .object({
    id: z.number().int(),
    ...systemConfigValueShape,
    remark: z.string().nullable(),
    updatedBy: z.string().nullable(),
    updatedByName: z.string().nullable(),
    updatedByArchived: z.boolean(),
    createdAt: z.string(),
    updatedAt: z.string(),
    ...systemConfigManagementFields,
  })
  .openapi("SystemConfigItem");

export const systemConfigValueResponseSchema = z
  .object({ ...systemConfigValueShape, ...systemConfigManagementFields })
  .openapi("SystemConfigValueResponse");

export const listConfigsQuerySchema = z.object({
  ...paginationQueryFields(),
  keyword: z.string().optional(),
  isBuiltin: z.enum(["true", "false"]).optional(),
  includeManaged: z.enum(["true", "false"]).optional(),
  sortBy: z.enum(["id", "configKey", "name", "updatedAt"]).default("id"),
  sortOrder: sortOrderSchema.default("asc"),
});

export const listConfigsResponseSchema = z
  .object({
    items: z.array(systemConfigItemSchema),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
  })
  .openapi("ListSystemConfigsResponse");

const configWriteSchema = z.object({
  configKey: configKeySchema,
  ...configInputFields,
  remark: optionalRemarkInputSchema,
});

export const createConfigBodySchema = configWriteSchema
  .extend({
    isBuiltin: configInputFields.isBuiltin.default(false),
  })
  .openapi("CreateSystemConfigRequest");

export const updateConfigBodySchema = configWriteSchema
  .partial()
  .openapi("UpdateSystemConfigRequest");

export const configIdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const configKeyParamSchema = z.object({
  key: z.string().trim().min(1).max(100),
});

export const deleteConfigResponseSchema = z
  .object({
    deleted: z.literal(true),
    id: z.number().int(),
  })
  .openapi("DeleteSystemConfigResponse");

export const refreshConfigCacheResponseSchema = z
  .object({
    clearedKeys: z.number().int(),
  })
  .openapi("RefreshConfigCacheResponse");

export type SystemConfigItemDto = z.infer<typeof systemConfigItemSchema>;
export type SystemConfigValueDto = z.infer<typeof systemConfigValueResponseSchema>;
