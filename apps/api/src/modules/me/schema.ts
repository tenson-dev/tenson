import { z } from "@hono/zod-openapi";
import { nameFieldSchema, optionalPhoneInputSchema } from "@workspace/shared";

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
