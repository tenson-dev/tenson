import { z } from "@hono/zod-openapi";
import { validationMessage } from "@workspace/shared";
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
    message: validationMessage("validation.updateRequired"),
  })
  .openapi("UpdateMeProfileBody");

export const updateMePreferencesBodySchema = z
  .strictObject({
    locale: z.enum(SUPPORTED_LOCALES).nullable().optional(),
    timezone: z
      .string()
      .refine(isTimeZone, validationMessage("validation.invalidTimeZone"))
      .nullable()
      .optional(),
  })
  .refine(({ locale, timezone }) => locale !== undefined || timezone !== undefined, {
    message: validationMessage("validation.preferencesRequired"),
  })
  .openapi("UpdateMePreferencesBody");
