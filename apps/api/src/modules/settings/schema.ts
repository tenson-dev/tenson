import { z } from "@hono/zod-openapi";
import { validationMessage } from "@workspace/shared";
import { publicSettingsSchema } from "@workspace/shared/settings";

const settingValueSchema = z.union([z.string(), z.number(), z.boolean()]);

export const settingItemSchema = z
  .object({
    key: z.string(),
    source: z.enum(["default", "config", "invalid"]),
    value: settingValueSchema.nullable(),
    defaultValue: settingValueSchema.nullable(),
    sensitive: z.boolean(),
    configured: z.boolean(),
    invalidRawValue: z.string().optional(),
    updatedAt: z.string().nullable(),
    updatedByName: z.string().nullable(),
    updatedByArchived: z.boolean(),
  })
  .openapi("SystemSettingItem");

export const settingGroupSchema = z
  .object({ id: z.string(), items: z.array(settingItemSchema) })
  .openapi("SystemSettingGroup");

export const listSettingsResponseSchema = z.object({ groups: z.array(settingGroupSchema) });
export const settingsGroupParamSchema = z.object({ group: z.string().min(1) });
export const patchSettingsBodySchema = z
  .record(z.string(), z.unknown())
  .refine((patch) => Object.keys(patch).length > 0, validationMessage("validation.updateRequired"))
  .openapi("SystemSettingPatch");

export const resetSettingsBodySchema = z
  .strictObject({ keys: z.array(z.string()).optional() })
  .openapi("SystemSettingReset");

export const publicSettingsResponseSchema = z
  .object(publicSettingsSchema.shape)
  .openapi("PublicSettings");

export type SettingItemDto = z.infer<typeof settingItemSchema>;
export type SettingGroupDto = z.infer<typeof settingGroupSchema>;
