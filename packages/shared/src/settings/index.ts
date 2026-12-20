import type { z } from "zod";

import { agentSettings } from "./agent";
import { brandingSettings } from "./branding";
import { generalSettings } from "./general";
import { limitsSettings } from "./limits";
import { defineSettingsRegistry } from "./registry";
import { retentionSettings } from "./retention";
import { securitySettings } from "./security";

export { agentSettings, allowSessionModelOverrideSetting } from "./agent";
export { defaultLocaleSetting, defaultTimezoneSetting, siteNameSetting } from "./general";
export { exportMaxRowsSetting, limitsSettings, storageMaxBytesSetting } from "./limits";
export {
  defineSetting,
  defineSettingGroup,
  defineSettingsRegistry,
  type SettingDefinition,
  type SettingGroup,
  type SettingReadPolicy,
  type SettingValue,
} from "./registry";

export {
  exportRetentionDaysSetting,
  logColdArchiveEnabledSetting,
  logColdArchivePrefixSetting,
  logRetentionDaysSettings,
  retentionSettings,
} from "./retention";
export {
  MAX_PASSWORD_HISTORY,
  MFA_POLICY_VALUES,
  type MfaPolicy,
  mfaPolicySetting,
  mfaRequiredRolesSetting,
  parseMfaRequiredRoles,
  passwordExpiryDaysSetting,
  passwordHistorySetting,
  passwordMinLengthSetting,
  passwordRequireLowercaseSetting,
  passwordRequireSymbolSetting,
  passwordRequireUppercaseSetting,
} from "./security";

export const systemSettings = defineSettingsRegistry([
  generalSettings,
  brandingSettings,
  securitySettings,
  retentionSettings,
  limitsSettings,
]);
export const agentSettingsRegistry = defineSettingsRegistry([agentSettings]);

// Configs share one key space and group locks across both administration surfaces.
export const managedSettings = defineSettingsRegistry([
  ...systemSettings.groups,
  ...agentSettingsRegistry.groups,
]);
export type SettingsRegistry = Pick<
  ReturnType<typeof defineSettingsRegistry>,
  "groups" | "getGroup" | "get"
>;

export const publicSettingsSchema = systemSettings.publicSchema;
export const publicSettingsDefaults = systemSettings.publicDefaults;
export const isSensitiveConfigKey = managedSettings.isSensitiveKey;

export type PublicSettings = z.output<typeof publicSettingsSchema>;
