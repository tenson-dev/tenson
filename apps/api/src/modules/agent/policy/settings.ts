import type { JudgePolicy, MemoryPolicy, RuntimePolicy } from "@tenson/agent/server";
import { AGENT_ATTACHMENT_HARD_MAX_FILES, VOICE_DICTATION_HARD_MAX_BYTES } from "@tenson/shared";
import {
  chatEnabledSetting,
  meteringEnforcementModeSetting,
  type MeteringEnforcementMode,
} from "@tenson/shared/settings";

import { resolveStrictSetting, type SettingsReader } from "../../settings/reader";

/**
 * Code-owned internal runtime defaults for AI Agent execution.
 * Kept as named constants rather than back-office UI knobs to minimize operator cognitive load.
 */
export const AGENT_RUNTIME_DEFAULTS = {
  stopAfterWrite: true,
  runDeadlineMs: 300_000,
  approvalTimeoutMinutes: 1_440,
  approvalNotifyDelayMs: 30_000,
  maxVisibleSkills: 10,
  toolCacheTtlMs: 15_000,
  defaultContextWindow: 16_384,
  compactionTriggerRatio: 0.9,
  compactionTimeoutMs: 30_000,
  attachmentReadTurnCharacters: 16_000,
  judgeMaxChars: 4_096,
} as const;

export const AGENT_MEMORY_DEFAULTS: MemoryPolicy = {
  recallTopK: 6,
  minScore: 0.35,
  recencyHalfLifeSeconds: 30 * 86_400,
  maxExtractPerTurn: 5,
  maxItemsPerOwner: 200,
};

const dictationDefaultBytes = Math.min(5 * 1024 * 1024, VOICE_DICTATION_HARD_MAX_BYTES);

export const AGENT_MEDIA_DEFAULTS = {
  maxFilesPerMessage: Math.min(5, AGENT_ATTACHMENT_HARD_MAX_FILES),
  maxPdfPages: 500,
  maxAudioSeconds: 600,
  inlineCharacters: 12_000,
  readTurnCharacters: 16_000,
  dictationMaxBytes: dictationDefaultBytes,
  dictationMaxSizeMb: Math.floor(dictationDefaultBytes / (1024 * 1024)),
  dictationMaxDurationSeconds: 120,
} as const;

export const AGENT_AUTOMATION_DEFAULTS = {
  maxPerUser: 50,
  maxConsecutiveFailures: 5,
  defaultTimeoutMs: 300_000,
  defaultApprovalTimeoutMinutes: 1_440,
} as const;

export const AGENT_EVALUATION_DEFAULTS = {
  judgeTimeoutMs: 15_000,
  judgeMaxChars: 4_096,
  passThreshold: 0.5,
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
  const chatEnabled = await resolveStrictSetting(settings, chatEnabledSetting);
  return {
    chatEnabled,
    stopAfterWrite: AGENT_RUNTIME_DEFAULTS.stopAfterWrite,
    runtime: {
      runDeadlineMs: AGENT_RUNTIME_DEFAULTS.runDeadlineMs,
      approvalTimeoutMinutes: AGENT_RUNTIME_DEFAULTS.approvalTimeoutMinutes,
      approvalNotifyDelayMs: AGENT_RUNTIME_DEFAULTS.approvalNotifyDelayMs,
      maxVisibleSkills: AGENT_RUNTIME_DEFAULTS.maxVisibleSkills,
      toolCacheTtlMs: AGENT_RUNTIME_DEFAULTS.toolCacheTtlMs,
      defaultContextWindow: AGENT_RUNTIME_DEFAULTS.defaultContextWindow,
      compactionTriggerRatio: AGENT_RUNTIME_DEFAULTS.compactionTriggerRatio,
      compactionTimeoutMs: AGENT_RUNTIME_DEFAULTS.compactionTimeoutMs,
      attachmentReadTurnCharacters: AGENT_RUNTIME_DEFAULTS.attachmentReadTurnCharacters,
      judgeMaxChars: AGENT_RUNTIME_DEFAULTS.judgeMaxChars,
    },
    memory: AGENT_MEMORY_DEFAULTS,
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
  _settings?: SettingsReader,
): Promise<AgentMediaPolicySnapshot> {
  return AGENT_MEDIA_DEFAULTS;
}

export interface AgentAutomationPolicySnapshot {
  readonly maxPerUser: number;
  readonly maxConsecutiveFailures: number;
  readonly defaultTimeoutMs: number;
  readonly defaultApprovalTimeoutMinutes: number;
}

export async function loadAgentAutomationPolicy(
  _settings?: SettingsReader,
): Promise<AgentAutomationPolicySnapshot> {
  return AGENT_AUTOMATION_DEFAULTS;
}

export interface AgentEvaluationPolicySnapshot {
  readonly judge: JudgePolicy;
  readonly judgeMaxChars: number;
  readonly passThreshold: number;
}

export async function loadAgentEvaluationPolicy(
  _settings?: SettingsReader,
): Promise<AgentEvaluationPolicySnapshot> {
  return {
    judge: {
      timeoutMs: AGENT_EVALUATION_DEFAULTS.judgeTimeoutMs,
    },
    judgeMaxChars: AGENT_EVALUATION_DEFAULTS.judgeMaxChars,
    passThreshold: AGENT_EVALUATION_DEFAULTS.passThreshold,
  };
}

export async function loadMeteringEnforcementMode(
  settings?: SettingsReader,
): Promise<MeteringEnforcementMode> {
  if (!settings) return "enforce";
  return resolveStrictSetting(settings, meteringEnforcementModeSetting);
}
