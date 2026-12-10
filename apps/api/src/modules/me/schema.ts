import { z } from "@hono/zod-openapi";
import { nameFieldSchema, optionalPhoneInputSchema } from "@workspace/shared";
import { isTimeZone, SUPPORTED_LOCALES } from "@workspace/shared/i18n";

import { authzMeResponseSchema } from "../authz/schema";
import { currentSessionResponseSchema } from "../sessions/schema";

export { currentSessionResponseSchema };

export const meResponseSchema = currentSessionResponseSchema
  .extend({
    authz: authzMeResponseSchema,
    departmentName: z.string().nullable(),
    roleNames: z.array(z.string()),
    phoneMasked: z.string().nullable(),
    hasPhone: z.boolean(),
    locale: z.enum(SUPPORTED_LOCALES).nullable(),
    timezone: z.string().nullable(),
    createdAt: z.iso.datetime(),
  })
  .openapi("MeResponse");

export const updateMeProfileBodySchema = z
  .strictObject({
    name: nameFieldSchema.optional(),
    phone: optionalPhoneInputSchema.nullable().optional(),
  })
  .refine(({ name, phone }) => name !== undefined || phone !== undefined, {
    message: "至少提供一项待修改字段",
  })
  .openapi("UpdateMeProfileBody");

export const updateMePreferencesBodySchema = z
  .strictObject({
    locale: z.enum(SUPPORTED_LOCALES).nullable().optional(),
    timezone: z.string().refine(isTimeZone, "请选择有效的 IANA 时区").nullable().optional(),
  })
  .refine(({ locale, timezone }) => locale !== undefined || timezone !== undefined, {
    message: "至少提供一项偏好设置",
  })
  .openapi("UpdateMePreferencesBody");
