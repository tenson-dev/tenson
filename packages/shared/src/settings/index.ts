import type { z } from "zod";

import {
  agentGovernanceSettings,
  agentKnowledgeSettings,
  agentMediaSettings,
  agentMemorySettings,
  agentSettings,
} from "./agent";
import { brandingSettings } from "./branding";
import { generalSettings } from "./general";
import { limitsSettings } from "./limits";
import { defineSettingsRegistry } from "./registry";
import { retentionSettings } from "./retention";
import { securitySettings } from "./security";
import { webhookSettings } from "./webhook";
export { webhookAlertSettings, webhookSettings } from "./webhook";

export {
  agentGovernanceSettings,
  agentKnowledgeSettings,
  agentMediaSettings,
  agentMemorySettings,
  agentSettings,
  allowSessionModelOverrideSetting,
  approvalNotifyDelaySecondsSetting,
  approvalTimeoutMinutesSetting,
  attachmentInlineCharactersSetting,
  attachmentMaxAudioSecondsSetting,
  attachmentMaxFilesSetting,
  attachmentMaxPdfPagesSetting,
  attachmentReadTurnCharactersSetting,
  automationDefaultApprovalTimeoutMinutesSetting,
  automationDefaultTimeoutSecondsSetting,
  automationMaxConsecutiveFailuresSetting,
  automationMaxPerUserSetting,
  chatEnabledSetting,
  compactionTimeoutSecondsSetting,
  compactionTriggerPercentSetting,
  defaultContextWindowSetting,
  dictationMaxDurationSecondsSetting,
  dictationMaxSizeMbSetting,
  evaluationExtraCriteriaSetting,
  evaluationJudgeMaxCharsSetting,
  evaluationJudgeTimeoutSecondsSetting,
  evaluationPassThresholdPercentSetting,
  maxVisibleSkillsSetting,
  memoryMaxExtractPerTurnSetting,
  memoryMaxItemsPerOwnerSetting,
  memoryMinScorePercentSetting,
  memoryRecallTopKSetting,
  memoryRecencyHalfLifeDaysSetting,
  METERING_ENFORCEMENT_MODES,
  knowledgeChunkStrategySetting,
  knowledgeChunkSizeSetting,
  knowledgeChunkOverlapSetting,
  knowledgeParentMaxCharsSetting,
  knowledgeRetrievalTopKSetting,
  knowledgeMinScorePercentSetting,
  knowledgeRerankMinScorePercentSetting,
  knowledgeExcerptMaxCharsSetting,
  meteringEnforcementModeSetting,
  runDeadlineSecondsSetting,
  stopAfterWriteSetting,
  toolCacheTtlSecondsSetting,
  type MeteringEnforcementMode,
} from "./agent";
export { defaultLocaleSetting, defaultTimezoneSetting, siteNameSetting } from "./general";
export { exportMaxRowsSetting, limitsSettings, storageMaxBytesSetting } from "./limits";
export {
  defineSetting,
  defineSettingGroup,
  defineSettingsRegistry,
  type SettingDefinition,
  type SettingDependency,
  type SettingGroup,
  type SettingGroupSection,
  type SettingNumberRange,
  type SettingReadPolicy,
  type SettingValue,
} from "./registry";

export {
  agentRetentionDaysSettings,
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
  webhookSettings,
]);
export const agentSettingsRegistry = defineSettingsRegistry([
  agentSettings,
  agentMemorySettings,
  agentKnowledgeSettings,
  agentMediaSettings,
  agentGovernanceSettings,
]);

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
