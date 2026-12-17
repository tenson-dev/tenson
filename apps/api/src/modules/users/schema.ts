import { z } from "@hono/zod-openapi";
import { createEncryptedSearchableField, type FieldCryptoKeyRing, schema } from "@workspace/db";
import {
  initialPasswordInputSchema,
  isValidPhoneNumber,
  maskPhone,
  nameFieldSchema,
  newPasswordInputSchema,
  normalizePhoneNumber,
  optionalPhoneInputSchema,
  USER_STATUS_VALUES,
  validationMessage,
} from "@workspace/shared";
import { getTableName } from "drizzle-orm";
import { parsePhoneNumberFromString } from "libphonenumber-js/min";

import { DomainError } from "../../lib/errors";
import { paginationQueryFields, sortOrderSchema } from "../../lib/list-query";
import { logger } from "../../lib/observability";

// Excel 和列表检索没有地区选择器，禁止按界面语言推断区号。
export function isInternationalPhoneNumber(value: string) {
  const normalized = normalizePhoneNumber(value);
  if (!normalized.startsWith("+") || !isValidPhoneNumber(normalized)) return false;
  const phone = parsePhoneNumberFromString(normalized, { extract: false });
  return phone?.number === normalized && phone.isValid();
}

export const USER_PHONE_BLIND_INDEX_CONTEXT = "user.phone" as const;

/**
 * Single authoritative encrypted-phone codec shared across User CRUD, read/export queries,
 * and bulk Excel import so blind-index context and decrypt-error handling never drift.
 */
export function createUserPhoneField(keyRing: FieldCryptoKeyRing) {
  return createEncryptedSearchableField({
    keyRing,
    context: { table: getTableName(schema.sysUsers), column: schema.sysUsers.phoneEncrypted.name },
    blindIndexContext: USER_PHONE_BLIND_INDEX_CONTEXT,
    normalize: normalizePhoneNumber,
    validate: (value) =>
      value.startsWith("+") ? isInternationalPhoneNumber(value) : isValidPhoneNumber(value),
    invalidMessage: validationMessage("validation.phoneInvalid"),
    createValidationError: () => DomainError.badRequest("validation.phoneInvalid"),
    mask: maskPhone,
    onDecryptError: (error, userId) => {
      logger.error(
        {
          scope: "[users]",
          userId,
          err: error,
        },
        "[users] Failed to decrypt User phone for display or lookup",
      );
    },
  });
}

export type UserPhoneField = ReturnType<typeof createUserPhoneField>;

export const usernameFieldSchema = z
  .string()
  .trim()
  .min(3, validationMessage("validation.usernameMin"))
  .max(30, validationMessage("validation.usernameMax"))
  .regex(/^[a-zA-Z0-9_.-]+$/, validationMessage("validation.usernameFormat"));

export const emailFieldSchema = z.email(validationMessage("validation.emailInvalid"));

export const userStatusFilterSchema = z.enum(USER_STATUS_VALUES);

export const userItemSchema = z
  .object({
    id: z.string(),
    username: z.string(),
    name: z.string(),
    email: z.string(),
    phoneMasked: z.string().nullable(),
    deptId: z.number().int().nullable(),
    deptName: z.string().nullable(),
    banned: z.boolean(),
    banReason: z.string().nullable(),
    isSuperAdmin: z.boolean(),
    serviceAccount: z.boolean(),
    roleIds: z.array(z.number().int()),
    roleNames: z.array(z.string()),
    createdBy: z.string().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .openapi("UserItem");

export const userExportQuerySchema = z.strictObject({
  keyword: z
    .string()
    .trim()
    .openapi({
      description: "Partial username, name or email, or an exact international phone number.",
    })
    .optional(),
  phone: z
    .string()
    .trim()
    .refine(isInternationalPhoneNumber, validationMessage("validation.internationalPhone"))
    .openapi({ description: "Exact international phone number, including + and the calling code." })
    .optional(),
  deptId: z.number().int().positive().optional(),
  status: userStatusFilterSchema.optional(),
  bannedSince: z.iso.datetime().optional(),
  bannedThrough: z.iso.datetime().optional(),
  startAt: z.iso.datetime().optional(),
  endAt: z.iso.datetime().optional(),
  endBefore: z.iso.datetime({ offset: true }).optional(),
  sortBy: z.enum(["createdAt", "name", "username"]).default("createdAt"),
  sortOrder: sortOrderSchema.default("desc"),
});

export const userListQuerySchema = z.object({
  ...userExportQuerySchema.shape,
  deptId: z.coerce.number().int().positive().optional(),
  ...paginationQueryFields(),
});

export const userListResponseSchema = z
  .object({
    items: z.array(userItemSchema),
    total: z.number().int().min(0),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
  })
  .openapi("UserListResponse");

export const userIdParamSchema = z.object({
  id: z.string().trim().min(1),
});

export const createUserBodySchema = z
  .object({
    username: usernameFieldSchema,
    name: nameFieldSchema,
    email: emailFieldSchema,
    phone: optionalPhoneInputSchema.nullable().optional(),
    password: initialPasswordInputSchema,
    mustChangePassword: z.boolean().optional(),
    deptId: z.number().int().positive(validationMessage("validation.departmentRequired")),
    roleIds: z.array(z.number().int().positive()).default([]),
  })
  .openapi("CreateUserBody");

export const createServiceAccountBodySchema = createUserBodySchema
  .omit({ password: true, mustChangePassword: true })
  .openapi("CreateServiceAccountBody");

export const updateUserBodySchema = z
  .object({
    name: nameFieldSchema.optional(),
    email: emailFieldSchema.optional(),
    phone: optionalPhoneInputSchema.nullable().optional(),
    deptId: z.number().int().positive().optional(),
    roleIds: z.array(z.number().int().positive()).optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.email !== undefined ||
      data.phone !== undefined ||
      data.deptId !== undefined ||
      data.roleIds !== undefined,
    { message: validationMessage("validation.updateRequired") },
  )
  .openapi("UpdateUserBody");

export const updateUserStatusBodySchema = z
  .object({
    banned: z.boolean(),
    banReason: z.string().trim().max(200).optional(),
  })
  .openapi("UpdateUserStatusBody");

export const batchUserStatusBodySchema = z
  .object({
    userIds: z.array(userIdParamSchema.shape.id).min(1),
    banned: z.boolean(),
  })
  .openapi("BatchUserStatusBody");

export const batchUserStatusResponseSchema = z
  .object({ updatedCount: z.number().int().nonnegative() })
  .openapi("BatchUserStatusResponse");

export type BatchUserStatusInput = z.infer<typeof batchUserStatusBodySchema>;

export const resetUserPasswordBodySchema = z
  .object({
    newPassword: newPasswordInputSchema,
    mustChangePassword: z.boolean().optional(),
  })
  .openapi("ResetUserPasswordBody");

export const resetUserPasswordResponseSchema = z
  .object({
    success: z.boolean(),
  })
  .openapi("ResetUserPasswordResponse");

export const userPhoneRevealResponseSchema = z
  .object({
    id: z.string(),
    phone: z.string().nullable(),
    phoneMasked: z.string().nullable(),
  })
  .openapi("UserPhoneRevealResponse");

export const deleteUserResponseSchema = z
  .object({
    deleted: z.literal(true),
    id: z.string(),
  })
  .openapi("DeleteUserResponse");

export type UserItemDto = z.infer<typeof userItemSchema>;
