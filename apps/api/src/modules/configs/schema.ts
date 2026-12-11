import { z } from "@hono/zod-openapi";
import { validationMessage } from "@workspace/shared";

export const configKeySchema = z
  .string()
  .trim()
  .min(2, validationMessage("validation.configKeyRange"))
  .max(100, validationMessage("validation.configKeyRange"))
  .regex(/^[a-zA-Z][a-zA-Z0-9._-]*$/, validationMessage("validation.configKeyFormat"));

const systemConfigManagementFields = {
  isSensitive: z.boolean(),
  managedGroup: z.string().nullable(),
};

export const systemConfigItemSchema = z
  .object({
    id: z.number().int(),
    configKey: z.string(),
    name: z.string(),
    configValue: z.string(),
    isBuiltin: z.boolean(),
    remark: z.string().nullable(),
    updatedBy: z.string().nullable(),
    updatedByName: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
    ...systemConfigManagementFields,
  })
  .openapi("SystemConfigItem");

export const systemConfigValueShape = {
  configKey: z.string(),
  name: z.string(),
  configValue: z.string(),
  isBuiltin: z.boolean(),
};

export const systemConfigValueResponseSchema = z
  .object({ ...systemConfigValueShape, ...systemConfigManagementFields })
  .openapi("SystemConfigValueResponse");

export const listConfigsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  keyword: z.string().optional(),
  isBuiltin: z.enum(["true", "false"]).optional(),
  sortBy: z.enum(["id", "configKey", "name", "updatedAt"]).default("id"),
  sortOrder: z.enum(["asc", "desc"]).default("asc"),
});

export const listConfigsResponseSchema = z
  .object({
    items: z.array(systemConfigItemSchema),
    total: z.number().int(),
    page: z.number().int(),
    pageSize: z.number().int(),
  })
  .openapi("ListSystemConfigsResponse");

export const createConfigBodySchema = z
  .object({
    configKey: configKeySchema,
    name: z
      .string()
      .trim()
      .min(1, validationMessage("validation.configNameRequired"))
      .max(100, validationMessage("validation.configNameMax")),
    configValue: z.string().max(4000, validationMessage("validation.configValueMax")),
    isBuiltin: z.boolean().default(false),
    remark: z
      .string()
      .trim()
      .max(500, validationMessage("validation.remarkMax"))
      .nullable()
      .optional(),
  })
  .openapi("CreateSystemConfigRequest");

export const updateConfigBodySchema = z
  .object({
    configKey: configKeySchema.optional(),
    name: z
      .string()
      .trim()
      .min(1, validationMessage("validation.configNameRequired"))
      .max(100, validationMessage("validation.configNameMax"))
      .optional(),
    configValue: z.string().max(4000, validationMessage("validation.configValueMax")).optional(),
    isBuiltin: z.boolean().optional(),
    remark: z
      .string()
      .trim()
      .max(500, validationMessage("validation.remarkMax"))
      .nullable()
      .optional(),
  })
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
