import { z } from "@hono/zod-openapi";
import { DATA_SCOPE_VALUES } from "@workspace/shared";

export const authzDataScopeRuleSchema = z.object({
  roleId: z.number().int(),
  roleCode: z.string(),
  dataScope: z.enum(DATA_SCOPE_VALUES),
  customDeptIds: z.array(z.number().int()),
});

export const authzMeResponseSchema = z
  .object({
    userId: z.string(),
    deptId: z.number().int().nullable(),
    deptPath: z.string().nullable(),
    deptName: z.string().nullable(),
    isSuperAdmin: z.boolean(),
    roleCodes: z.array(z.string()),
    permissions: z.array(z.string()),
    dataScopes: z.array(authzDataScopeRuleSchema),
  })
  .openapi("AuthzMeResponse");
