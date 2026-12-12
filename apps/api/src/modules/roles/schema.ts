import { z } from "@hono/zod-openapi";
import { validationMessage } from "@workspace/shared";
import { DATA_SCOPE_VALUES, PERMISSION_TYPE_VALUES } from "@workspace/shared";

export const roleStatusSchema = z.enum(["active", "disabled"]);

export const permissionCatalogItemSchema = z
  .object({
    id: z.number().int(),
    parentId: z.number().int().nullable(),
    code: z.string(),
    name: z.string(),
    type: z.enum(PERMISSION_TYPE_VALUES),
    routeKey: z.string().nullable(),
    icon: z.string().nullable(),
    sortOrder: z.number().int(),
  })
  .openapi("PermissionCatalogItem");

export const permissionListResponseSchema = z
  .object({
    items: z.array(permissionCatalogItemSchema),
  })
  .openapi("PermissionListResponse");

export const roleItemSchema = z
  .object({
    id: z.number().int(),
    code: z.string(),
    name: z.string(),
    dataScope: z.enum(DATA_SCOPE_VALUES),
    status: roleStatusSchema,
    permissionCodes: z.array(z.string()),
    customDeptIds: z.array(z.number().int()),
    userCount: z.number().int(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .openapi("RoleItem");

export const roleOptionsResponseSchema = z
  .object({
    items: z.array(roleItemSchema.pick({ id: true, name: true, code: true })),
  })
  .openapi("RoleOptionsResponse");

export const roleListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  keyword: z.string().trim().optional(),
  status: roleStatusSchema.optional(),
  sortBy: z.enum(["createdAt", "name", "code", "id"]).default("id"),
  sortOrder: z.enum(["asc", "desc"]).default("asc"),
});

export const roleListResponseSchema = z
  .object({
    items: z.array(roleItemSchema),
    total: z.number().int().min(0),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
  })
  .openapi("RoleListResponse");

export const roleIdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const createRoleBodySchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(2, validationMessage("validation.roleCodeMin"))
      .max(64, validationMessage("validation.roleCodeRange"))
      .regex(/^[a-zA-Z0-9_-]+$/, validationMessage("validation.roleCodeFormat")),
    name: z
      .string()
      .trim()
      .min(1, validationMessage("validation.roleNameRequired"))
      .max(100, validationMessage("validation.roleNameMax")),
    dataScope: z.enum(DATA_SCOPE_VALUES).default("SELF"),
    status: roleStatusSchema.default("active"),
    permissionCodes: z.array(z.string().trim().min(1)).default([]),
    customDeptIds: z.array(z.number().int().positive()).default([]),
  })
  .openapi("CreateRoleBody");

export const updateRoleBodySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, validationMessage("validation.roleNameRequired"))
      .max(100)
      .optional(),
    dataScope: z.enum(DATA_SCOPE_VALUES).optional(),
    status: roleStatusSchema.optional(),
    permissionCodes: z.array(z.string().trim().min(1)).optional(),
    customDeptIds: z.array(z.number().int().positive()).optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.dataScope !== undefined ||
      data.status !== undefined ||
      data.permissionCodes !== undefined ||
      data.customDeptIds !== undefined,
    { message: validationMessage("validation.updateRequired") },
  )
  .openapi("UpdateRoleBody");

export const deleteRoleResponseSchema = z
  .object({
    deleted: z.boolean(),
    id: z.number().int(),
  })
  .openapi("DeleteRoleResponse");

export type PermissionCatalogItemDto = z.infer<typeof permissionCatalogItemSchema>;
export type RoleItemDto = z.infer<typeof roleItemSchema>;
