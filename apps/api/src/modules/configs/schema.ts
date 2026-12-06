import { z } from "@hono/zod-openapi";

export const configKeySchema = z
  .string()
  .trim()
  .min(2)
  .max(100)
  .regex(/^[a-zA-Z][a-zA-Z0-9._-]*$/, "参数键须以字母开头，仅允许字母、数字、点、下划线和连字符");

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
  })
  .openapi("SystemConfigItem");

export const systemConfigValueResponseSchema = z
  .object({
    configKey: z.string(),
    name: z.string(),
    configValue: z.string(),
    isBuiltin: z.boolean(),
  })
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
    name: z.string().trim().min(1).max(100),
    configValue: z.string().max(4000),
    isBuiltin: z.boolean().default(false),
    remark: z.string().trim().max(500).nullable().optional(),
  })
  .openapi("CreateSystemConfigRequest");

export const updateConfigBodySchema = z
  .object({
    configKey: configKeySchema.optional(),
    name: z.string().trim().min(1).max(100).optional(),
    configValue: z.string().max(4000).optional(),
    isBuiltin: z.boolean().optional(),
    remark: z.string().trim().max(500).nullable().optional(),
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
