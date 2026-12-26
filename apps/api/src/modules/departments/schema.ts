import { z } from "@hono/zod-openapi";
import { DEPARTMENT_SORT_ORDER_MAX, validationMessage } from "@tenson/shared";

export const departmentStatusSchema = z.enum(["active", "disabled"]);

export const departmentItemSchema = z
  .object({
    id: z.number().int(),
    parentId: z.number().int().nullable(),
    isRoot: z.boolean(),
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

const departmentSortOrderSchema = z.number().int().min(0).max(DEPARTMENT_SORT_ORDER_MAX);
const departmentNameSchema = z
  .string()
  .trim()
  .min(1, validationMessage("validation.departmentNameRequired"))
  .max(100, validationMessage("validation.departmentNameMax"));

export const createDepartmentBodySchema = z
  .object({
    parentId: z.number().int().positive(),
    name: departmentNameSchema,
    sortOrder: departmentSortOrderSchema.default(0),
    status: departmentStatusSchema.default("active"),
  })
  .openapi("CreateDepartmentBody");

export const updateDepartmentBodySchema = z
  .object({
    name: departmentNameSchema.optional(),
    sortOrder: departmentSortOrderSchema.optional(),
    status: departmentStatusSchema.optional(),
  })
  .refine(
    (data) => data.name !== undefined || data.sortOrder !== undefined || data.status !== undefined,
    { error: validationMessage("validation.updateRequired") },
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
