import type { z } from "zod";

import { generalSettings } from "./general";
import { defineSettingsRegistry } from "./registry";

export { defaultLocaleSetting, defaultTimezoneSetting, siteNameSetting } from "./general";
export {
  defineSetting,
  defineSettingGroup,
  defineSettingsRegistry,
  type SettingDefinition,
  type SettingGroup,
  type SettingReadPolicy,
  type SettingValue,
} from "./registry";

export const systemSettings = defineSettingsRegistry([generalSettings]);
export const publicSettingsSchema = systemSettings.publicSchema;
export const publicSettingsDefaults = systemSettings.publicDefaults;
export const isSensitiveConfigKey = systemSettings.isSensitiveKey;

export type PublicSettings = z.output<typeof publicSettingsSchema>;
