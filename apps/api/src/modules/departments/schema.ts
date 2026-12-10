import { z } from "@hono/zod-openapi";
import { validationMessage } from "@workspace/shared";

export const departmentStatusSchema = z.enum(["active", "disabled"]);

export const departmentItemSchema = z
  .object({
    id: z.number().int(),
    parentId: z.number().int().nullable(),
    name: z.string(),
    path: z.string(),
    sortOrder: z.number().int(),
    status: departmentStatusSchema,
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .openapi("DepartmentItem");

export const departmentListQuerySchema = z.object({
  keyword: z.string().trim().optional(),
  status: departmentStatusSchema.optional(),
});

export const departmentListResponseSchema = z
  .object({
    items: z.array(departmentItemSchema),
  })
  .openapi("DepartmentListResponse");

export const departmentIdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const createDepartmentBodySchema = z
  .object({
    parentId: z.number().int().positive(),
    name: z
      .string()
      .trim()
      .min(1, validationMessage("validation.departmentNameRequired"))
      .max(100, validationMessage("validation.departmentNameMax")),
    sortOrder: z.number().int().min(0).max(99999).default(0),
    status: departmentStatusSchema.default("active"),
  })
  .openapi("CreateDepartmentBody");

export const updateDepartmentBodySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, validationMessage("validation.departmentNameRequired"))
      .max(100)
      .optional(),
    sortOrder: z.number().int().min(0).max(99999).optional(),
    status: departmentStatusSchema.optional(),
  })
  .refine(
    (data) => data.name !== undefined || data.sortOrder !== undefined || data.status !== undefined,
    { message: validationMessage("validation.updateRequired") },
  )
  .openapi("UpdateDepartmentBody");

export const moveDepartmentBodySchema = z
  .object({
    targetParentId: z.number().int().positive(),
  })
  .openapi("MoveDepartmentBody");

export const deleteDepartmentResponseSchema = z
  .object({
    deleted: z.boolean(),
    id: z.number().int(),
  })
  .openapi("DeleteDepartmentResponse");

export type DepartmentItemDto = z.infer<typeof departmentItemSchema>;
