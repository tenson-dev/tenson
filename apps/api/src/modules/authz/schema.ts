import { z } from "@hono/zod-openapi";
import { DATA_SCOPE_VERDICTS, DATA_SCOPE_REASONS } from "@tenson/db";
import { type AuthzSnapshot, DATA_SCOPE_VALUES } from "@tenson/shared";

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

export type AuthzMeResponseDto = z.infer<typeof authzMeResponseSchema>;

export function toAuthzMeResponseDto(authz: AuthzSnapshot): AuthzMeResponseDto {
  return {
    userId: authz.userId,
    deptId: authz.deptId,
    deptPath: authz.deptPath,
    deptName: authz.deptName,
    isSuperAdmin: authz.isSuperAdmin,
    roleCodes: authz.roleCodes,
    permissions: authz.permissions,
    dataScopes: authz.dataScopes,
  };
}

const diagnosisUserSchema = z.object({
  id: z.string(),
  username: z.string(),
  name: z.string(),
  serviceAccount: z.boolean(),
  banned: z.boolean(),
});
export const diagnosisSearchSchema = z.object({ keyword: z.string().trim().max(128).optional() });
export const diagnosisUsersSchema = z
  .object({ items: z.array(diagnosisUserSchema) })
  .openapi("DiagnosisUsers");

export const diagnosisQuerySchema = z.object({
  targetUserId: z.string().trim().min(1),
  permissionCode: z.string().trim().min(1).max(160).optional(),
  targetDeptId: z.coerce.number().int().positive().optional(),
  createdByUserId: z.string().trim().min(1).optional(),
  apiKeyId: z.uuid().optional(),
});
const verdictSchema = z.enum(DATA_SCOPE_VERDICTS);
export const accessDiagnosisSchema = z
  .object({
    user: diagnosisUserSchema,
    isSuperAdmin: z.boolean(),
    roles: z.array(
      z.object({
        id: z.number().int(),
        code: z.string(),
        name: z.string(),
        status: z.enum(["active", "disabled"]),
        inactiveReason: z.literal("role_disabled").nullable(),
        dataScope: z.enum(DATA_SCOPE_VALUES),
      }),
    ),
    permissions: z.array(
      z.object({
        code: z.string(),
        sourceRoleIds: z.array(z.number().int()),
        disabledRoleIds: z.array(z.number().int()),
        effective: z.boolean(),
        excludedByApiKey: z.boolean(),
      }),
    ),
    apiKeys: z.array(
      z.object({
        id: z.uuid(),
        name: z.string(),
        prefix: z.string(),
        expiresAt: z.iso.datetime(),
        permissions: z.array(z.string()),
      }),
    ),
    dataScopes: z.array(
      authzDataScopeRuleSchema.omit({ customDeptIds: true }).extend({
        verdict: verdictSchema.nullable(),
        reason: z.enum(DATA_SCOPE_REASONS).nullable(),
      }),
    ),
    visibleDepartmentCount: z.number().int(),
    hiddenDepartmentCount: z.number().int(),
    departmentPreview: z.array(z.object({ id: z.number().int(), name: z.string() })),
    verdict: verdictSchema,
    reason: z.enum([
      "user_disabled",
      "permission_missing",
      "api_key_restricted",
      "scope_denied",
      "creator_required",
      "granted",
    ]),
  })
  .openapi("AccessDiagnosis");

export type AccessDiagnosis = z.output<typeof accessDiagnosisSchema>;
export type DiagnosisQuery = z.output<typeof diagnosisQuerySchema>;
