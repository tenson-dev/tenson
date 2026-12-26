import type { JudgePolicy, MemoryPolicy, RuntimePolicy } from "@tenson/agent/server";
import { AGENT_ATTACHMENT_HARD_MAX_FILES, VOICE_DICTATION_HARD_MAX_BYTES } from "@tenson/shared";
import {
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
  meteringEnforcementModeSetting,
  runDeadlineSecondsSetting,
  stopAfterWriteSetting,
  toolCacheTtlSecondsSetting,
  type MeteringEnforcementMode,
} from "@tenson/shared/settings";

import {
  resolveStrictSetting,
  resolveStrictSettings,
  type SettingsReader,
} from "../../settings/reader";

const runtimeSettingMap = {
  chatEnabled: chatEnabledSetting,
  stopAfterWrite: stopAfterWriteSetting,
  runDeadlineSeconds: runDeadlineSecondsSetting,
  approvalTimeoutMinutes: approvalTimeoutMinutesSetting,
  approvalNotifyDelaySeconds: approvalNotifyDelaySecondsSetting,
  maxVisibleSkills: maxVisibleSkillsSetting,
  toolCacheTtlSeconds: toolCacheTtlSecondsSetting,
  defaultContextWindow: defaultContextWindowSetting,
  compactionTriggerPercent: compactionTriggerPercentSetting,
  compactionTimeoutSeconds: compactionTimeoutSecondsSetting,
  attachmentReadTurnCharacters: attachmentReadTurnCharactersSetting,
  judgeMaxChars: evaluationJudgeMaxCharsSetting,
  memoryRecallTopK: memoryRecallTopKSetting,
  memoryMinScorePercent: memoryMinScorePercentSetting,
  memoryRecencyHalfLifeDays: memoryRecencyHalfLifeDaysSetting,
  memoryMaxExtractPerTurn: memoryMaxExtractPerTurnSetting,
  memoryMaxItemsPerOwner: memoryMaxItemsPerOwnerSetting,
} as const;

const mediaSettingMap = {
  maxFilesPerMessage: attachmentMaxFilesSetting,
  maxPdfPages: attachmentMaxPdfPagesSetting,
  maxAudioSeconds: attachmentMaxAudioSecondsSetting,
  inlineCharacters: attachmentInlineCharactersSetting,
  readTurnCharacters: attachmentReadTurnCharactersSetting,
  dictationMaxSizeMb: dictationMaxSizeMbSetting,
  dictationMaxDurationSeconds: dictationMaxDurationSecondsSetting,
} as const;

const automationSettingMap = {
  maxPerUser: automationMaxPerUserSetting,
  maxConsecutiveFailures: automationMaxConsecutiveFailuresSetting,
  defaultTimeoutSeconds: automationDefaultTimeoutSecondsSetting,
  defaultApprovalTimeoutMinutes: automationDefaultApprovalTimeoutMinutesSetting,
} as const;

const evaluationSettingMap = {
  judgeTimeoutSeconds: evaluationJudgeTimeoutSecondsSetting,
  judgeMaxChars: evaluationJudgeMaxCharsSetting,
  passThresholdPercent: evaluationPassThresholdPercentSetting,
  extraCriteria: evaluationExtraCriteriaSetting,
} as const;

export interface AgentRunPolicySnapshot {
  readonly chatEnabled: boolean;
  readonly stopAfterWrite: boolean;
  readonly runtime: RuntimePolicy;
  readonly memory: MemoryPolicy;
}

export async function loadAgentRunPolicy(
  settings: SettingsReader,
): Promise<AgentRunPolicySnapshot> {
  const values = await resolveStrictSettings(settings, runtimeSettingMap);
  return {
    chatEnabled: values.chatEnabled,
    stopAfterWrite: values.stopAfterWrite,
    runtime: {
      runDeadlineMs: values.runDeadlineSeconds * 1000,
      approvalTimeoutMinutes: values.approvalTimeoutMinutes,
      approvalNotifyDelayMs: values.approvalNotifyDelaySeconds * 1000,
      maxVisibleSkills: values.maxVisibleSkills,
      toolCacheTtlMs: values.toolCacheTtlSeconds * 1000,
      defaultContextWindow: values.defaultContextWindow,
      compactionTriggerRatio: values.compactionTriggerPercent / 100,
      compactionTimeoutMs: values.compactionTimeoutSeconds * 1000,
      attachmentReadTurnCharacters: values.attachmentReadTurnCharacters,
      judgeMaxChars: values.judgeMaxChars,
    },
    memory: {
      recallTopK: values.memoryRecallTopK,
      minScore: values.memoryMinScorePercent / 100,
      recencyHalfLifeSeconds: values.memoryRecencyHalfLifeDays * 86_400,
      maxExtractPerTurn: values.memoryMaxExtractPerTurn,
      maxItemsPerOwner: values.memoryMaxItemsPerOwner,
    },
  };
}

export interface AgentMediaPolicySnapshot {
  readonly maxFilesPerMessage: number;
  readonly maxPdfPages: number;
  readonly maxAudioSeconds: number;
  readonly inlineCharacters: number;
  readonly readTurnCharacters: number;
  readonly dictationMaxBytes: number;
  readonly dictationMaxSizeMb: number;
  readonly dictationMaxDurationSeconds: number;
}

export async function loadAgentMediaPolicy(
  settings: SettingsReader,
): Promise<AgentMediaPolicySnapshot> {
  const values = await resolveStrictSettings(settings, mediaSettingMap);
  const maxFilesPerMessage = Math.min(values.maxFilesPerMessage, AGENT_ATTACHMENT_HARD_MAX_FILES);
  const dictationMaxBytes = Math.min(
    values.dictationMaxSizeMb * 1024 * 1024,
    VOICE_DICTATION_HARD_MAX_BYTES,
  );
  return {
    maxFilesPerMessage,
    maxPdfPages: values.maxPdfPages,
    maxAudioSeconds: values.maxAudioSeconds,
    inlineCharacters: values.inlineCharacters,
    readTurnCharacters: values.readTurnCharacters,
    dictationMaxBytes,
    dictationMaxSizeMb: Math.floor(dictationMaxBytes / (1024 * 1024)),
    dictationMaxDurationSeconds: values.dictationMaxDurationSeconds,
  };
}

export interface AgentAutomationPolicySnapshot {
  readonly maxPerUser: number;
  readonly maxConsecutiveFailures: number;
  readonly defaultTimeoutMs: number;
  readonly defaultApprovalTimeoutMinutes: number;
}

export async function loadAgentAutomationPolicy(
  settings: SettingsReader,
): Promise<AgentAutomationPolicySnapshot> {
  const values = await resolveStrictSettings(settings, automationSettingMap);
  return {
    maxPerUser: values.maxPerUser,
    maxConsecutiveFailures: values.maxConsecutiveFailures,
    defaultTimeoutMs: values.defaultTimeoutSeconds * 1000,
    defaultApprovalTimeoutMinutes: values.defaultApprovalTimeoutMinutes,
  };
}

export interface AgentEvaluationPolicySnapshot {
  readonly judge: JudgePolicy;
  readonly judgeMaxChars: number;
  readonly passThreshold: number;
}

export async function loadAgentEvaluationPolicy(
  settings: SettingsReader,
): Promise<AgentEvaluationPolicySnapshot> {
  const values = await resolveStrictSettings(settings, evaluationSettingMap);
  return {
    judge: {
      timeoutMs: values.judgeTimeoutSeconds * 1000,
      extraCriteria: values.extraCriteria || undefined,
    },
    judgeMaxChars: values.judgeMaxChars,
    passThreshold: values.passThresholdPercent / 100,
  };
}

export async function loadMeteringEnforcementMode(
  settings?: SettingsReader,
): Promise<MeteringEnforcementMode> {
  if (!settings) return "enforce";
  return resolveStrictSetting(settings, meteringEnforcementModeSetting);
}
