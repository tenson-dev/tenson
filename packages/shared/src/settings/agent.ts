import { z } from "zod";

import { knowledgeChunkStrategies } from "../agent-knowledge";
import { defineSetting, defineSettingGroup } from "./registry";

export const METERING_ENFORCEMENT_MODES = ["off", "observe", "enforce"] as const;
export type MeteringEnforcementMode = (typeof METERING_ENFORCEMENT_MODES)[number];

function intRange(min: number, max: number) {
  return {
    schema: z.int().min(min).max(max),
    numberRange: { min, max, step: 1 },
  } as const;
}

// ---------------------------------------------------------------------------
// Group 1: agent (Chat & Runtime Policy)
// ---------------------------------------------------------------------------

export const chatEnabledSetting = defineSetting({
  key: "agent.chatEnabled",
  group: "agent",
  name: "启用对话服务",
  type: "boolean",
  schema: z.boolean(),
  defaultValue: true,
  labelKey: "settings.fields.agentChatEnabled.label",
  descriptionKey: "settings.fields.agentChatEnabled.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const allowSessionModelOverrideSetting = defineSetting({
  key: "agent.allowSessionModelOverride",
  group: "agent",
  name: "允许会话级切换模型与推理强度",
  type: "boolean",
  schema: z.boolean(),
  defaultValue: true,
  labelKey: "settings.fields.allowSessionModelOverride.label",
  descriptionKey: "settings.fields.allowSessionModelOverride.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const stopAfterWriteSetting = defineSetting({
  key: "agent.stopAfterWrite",
  group: "agent",
  name: "写操作后默认停止本轮",
  type: "boolean",
  schema: z.boolean(),
  defaultValue: true,
  labelKey: "settings.fields.agentStopAfterWrite.label",
  descriptionKey: "settings.fields.agentStopAfterWrite.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const runDeadlineSecondsSetting = defineSetting({
  key: "agent.runDeadlineSeconds",
  group: "agent",
  name: "单次对话运行超时（秒）",
  type: "integer",
  ...intRange(30, 1800),
  defaultValue: 300,
  labelKey: "settings.fields.agentRunDeadlineSeconds.label",
  descriptionKey: "settings.fields.agentRunDeadlineSeconds.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const approvalTimeoutMinutesSetting = defineSetting({
  key: "agent.approvalTimeoutMinutes",
  group: "agent",
  name: "对话审批过期时间（分钟）",
  type: "integer",
  ...intRange(5, 10080),
  defaultValue: 1440,
  labelKey: "settings.fields.agentApprovalTimeoutMinutes.label",
  descriptionKey: "settings.fields.agentApprovalTimeoutMinutes.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const approvalNotifyDelaySecondsSetting = defineSetting({
  key: "agent.approvalNotifyDelaySeconds",
  group: "agent",
  name: "在线审批延迟提醒（秒）",
  type: "integer",
  ...intRange(0, 300),
  defaultValue: 30,
  labelKey: "settings.fields.agentApprovalNotifyDelaySeconds.label",
  descriptionKey: "settings.fields.agentApprovalNotifyDelaySeconds.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const maxVisibleSkillsSetting = defineSetting({
  key: "agent.maxVisibleSkills",
  group: "agent",
  name: "单次对话可见技能上限",
  type: "integer",
  ...intRange(1, 50),
  defaultValue: 10,
  labelKey: "settings.fields.agentMaxVisibleSkills.label",
  descriptionKey: "settings.fields.agentMaxVisibleSkills.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const toolCacheTtlSecondsSetting = defineSetting({
  key: "agent.toolCacheTtlSeconds",
  group: "agent",
  name: "只读工具缓存时长（秒）",
  type: "integer",
  ...intRange(0, 300),
  defaultValue: 15,
  labelKey: "settings.fields.agentToolCacheTtlSeconds.label",
  descriptionKey: "settings.fields.agentToolCacheTtlSeconds.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const defaultContextWindowSetting = defineSetting({
  key: "agent.defaultContextWindow",
  group: "agent",
  name: "未登记模型默认上下文窗口",
  type: "integer",
  ...intRange(4096, 1_048_576),
  defaultValue: 16_384,
  labelKey: "settings.fields.agentDefaultContextWindow.label",
  descriptionKey: "settings.fields.agentDefaultContextWindow.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const compactionTriggerPercentSetting = defineSetting({
  key: "agent.compactionTriggerPercent",
  group: "agent",
  name: "上下文自动压缩触发比例（%）",
  type: "integer",
  ...intRange(50, 95),
  defaultValue: 90,
  labelKey: "settings.fields.agentCompactionTriggerPercent.label",
  descriptionKey: "settings.fields.agentCompactionTriggerPercent.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const compactionTimeoutSecondsSetting = defineSetting({
  key: "agent.compactionTimeoutSeconds",
  group: "agent",
  name: "上下文摘要生成超时（秒）",
  type: "integer",
  ...intRange(5, 120),
  defaultValue: 30,
  labelKey: "settings.fields.agentCompactionTimeoutSeconds.label",
  descriptionKey: "settings.fields.agentCompactionTimeoutSeconds.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const agentSettings = defineSettingGroup({
  id: "agent",
  labelKey: "settings.groups.agent",
  descriptionKey: "system.settings.groupDescriptions.agent",
  sections: [
    {
      id: "chat",
      titleKey: "system.settings.sections.agentChat",
      keys: [
        chatEnabledSetting.key,
        allowSessionModelOverrideSetting.key,
        stopAfterWriteSetting.key,
      ],
    },
    {
      id: "execution",
      titleKey: "system.settings.sections.agentExecution",
      keys: [
        runDeadlineSecondsSetting.key,
        approvalTimeoutMinutesSetting.key,
        approvalNotifyDelaySecondsSetting.key,
        maxVisibleSkillsSetting.key,
        toolCacheTtlSecondsSetting.key,
      ],
    },
    {
      id: "context",
      titleKey: "system.settings.sections.agentContext",
      keys: [
        defaultContextWindowSetting.key,
        compactionTriggerPercentSetting.key,
        compactionTimeoutSecondsSetting.key,
      ],
    },
  ],
  settings: [
    chatEnabledSetting,
    allowSessionModelOverrideSetting,
    stopAfterWriteSetting,
    runDeadlineSecondsSetting,
    approvalTimeoutMinutesSetting,
    approvalNotifyDelaySecondsSetting,
    maxVisibleSkillsSetting,
    toolCacheTtlSecondsSetting,
    defaultContextWindowSetting,
    compactionTriggerPercentSetting,
    compactionTimeoutSecondsSetting,
  ],
});

// ---------------------------------------------------------------------------
// Group 2: memory (Agent Memory Policy)
// ---------------------------------------------------------------------------

export const memoryRecallTopKSetting = defineSetting({
  key: "agent.memory.recallTopK",
  group: "memory",
  name: "每次召回记忆条数",
  type: "integer",
  ...intRange(1, 20),
  defaultValue: 6,
  labelKey: "settings.fields.agentMemoryRecallTopK.label",
  descriptionKey: "settings.fields.agentMemoryRecallTopK.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const memoryMinScorePercentSetting = defineSetting({
  key: "agent.memory.minScorePercent",
  group: "memory",
  name: "记忆召回最低相关度（%）",
  type: "integer",
  ...intRange(0, 95),
  defaultValue: 35,
  labelKey: "settings.fields.agentMemoryMinScorePercent.label",
  descriptionKey: "settings.fields.agentMemoryMinScorePercent.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const memoryRecencyHalfLifeDaysSetting = defineSetting({
  key: "agent.memory.recencyHalfLifeDays",
  group: "memory",
  name: "记忆时效衰减半衰期（天）",
  type: "integer",
  ...intRange(1, 365),
  defaultValue: 30,
  labelKey: "settings.fields.agentMemoryRecencyHalfLifeDays.label",
  descriptionKey: "settings.fields.agentMemoryRecencyHalfLifeDays.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const memoryMaxExtractPerTurnSetting = defineSetting({
  key: "agent.memory.maxExtractPerTurn",
  group: "memory",
  name: "单轮最多抽取记忆条数",
  type: "integer",
  ...intRange(1, 10),
  defaultValue: 5,
  labelKey: "settings.fields.agentMemoryMaxExtractPerTurn.label",
  descriptionKey: "settings.fields.agentMemoryMaxExtractPerTurn.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const memoryMaxItemsPerOwnerSetting = defineSetting({
  key: "agent.memory.maxItemsPerOwner",
  group: "memory",
  name: "单用户记忆总量上限",
  type: "integer",
  ...intRange(0, 2000),
  defaultValue: 200,
  labelKey: "settings.fields.agentMemoryMaxItemsPerOwner.label",
  descriptionKey: "settings.fields.agentMemoryMaxItemsPerOwner.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const agentMemorySettings = defineSettingGroup({
  id: "memory",
  labelKey: "settings.groups.agentMemory",
  descriptionKey: "system.settings.groupDescriptions.memory",
  settings: [
    memoryRecallTopKSetting,
    memoryMinScorePercentSetting,
    memoryRecencyHalfLifeDaysSetting,
    memoryMaxExtractPerTurnSetting,
    memoryMaxItemsPerOwnerSetting,
  ],
});

// ---------------------------------------------------------------------------
// Group 3: media (Attachments & Voice Dictation Limits)
// ---------------------------------------------------------------------------

export const attachmentMaxFilesSetting = defineSetting({
  key: "agent.attachment.maxFilesPerMessage",
  group: "media",
  name: "单条消息最大附件数",
  type: "integer",
  ...intRange(1, 10),
  defaultValue: 5,
  labelKey: "settings.fields.agentAttachmentMaxFiles.label",
  descriptionKey: "settings.fields.agentAttachmentMaxFiles.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const attachmentMaxPdfPagesSetting = defineSetting({
  key: "agent.attachment.maxPdfPages",
  group: "media",
  name: "PDF 最大页数上限",
  type: "integer",
  ...intRange(1, 1000),
  defaultValue: 500,
  labelKey: "settings.fields.agentAttachmentMaxPdfPages.label",
  descriptionKey: "settings.fields.agentAttachmentMaxPdfPages.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const attachmentMaxAudioSecondsSetting = defineSetting({
  key: "agent.attachment.maxAudioSeconds",
  group: "media",
  name: "音频附件最大时长（秒）",
  type: "integer",
  ...intRange(30, 3600),
  defaultValue: 600,
  labelKey: "settings.fields.agentAttachmentMaxAudioSeconds.label",
  descriptionKey: "settings.fields.agentAttachmentMaxAudioSeconds.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const attachmentInlineCharactersSetting = defineSetting({
  key: "agent.attachment.inlineCharacters",
  group: "media",
  name: "文档内联字符预算",
  type: "integer",
  ...intRange(2000, 64_000),
  defaultValue: 12_000,
  labelKey: "settings.fields.agentAttachmentInlineCharacters.label",
  descriptionKey: "settings.fields.agentAttachmentInlineCharacters.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const attachmentReadTurnCharactersSetting = defineSetting({
  key: "agent.attachment.readTurnCharacters",
  group: "media",
  name: "单轮读取附件字符上限",
  type: "integer",
  ...intRange(4000, 64_000),
  defaultValue: 16_000,
  labelKey: "settings.fields.agentAttachmentReadTurnCharacters.label",
  descriptionKey: "settings.fields.agentAttachmentReadTurnCharacters.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const dictationMaxSizeMbSetting = defineSetting({
  key: "agent.dictation.maxSizeMb",
  group: "media",
  name: "语音听写文件大小上限（MiB）",
  type: "integer",
  ...intRange(1, 20),
  defaultValue: 5,
  labelKey: "settings.fields.agentDictationMaxSizeMb.label",
  descriptionKey: "settings.fields.agentDictationMaxSizeMb.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const dictationMaxDurationSecondsSetting = defineSetting({
  key: "agent.dictation.maxDurationSeconds",
  group: "media",
  name: "语音听写最大时长（秒）",
  type: "integer",
  ...intRange(10, 600),
  defaultValue: 120,
  labelKey: "settings.fields.agentDictationMaxDurationSeconds.label",
  descriptionKey: "settings.fields.agentDictationMaxDurationSeconds.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const agentMediaSettings = defineSettingGroup({
  id: "media",
  labelKey: "settings.groups.agentMedia",
  descriptionKey: "system.settings.groupDescriptions.media",
  sections: [
    {
      id: "attachments",
      titleKey: "system.settings.sections.agentAttachments",
      keys: [
        attachmentMaxFilesSetting.key,
        attachmentMaxPdfPagesSetting.key,
        attachmentMaxAudioSecondsSetting.key,
        attachmentInlineCharactersSetting.key,
        attachmentReadTurnCharactersSetting.key,
      ],
    },
    {
      id: "dictation",
      titleKey: "system.settings.sections.agentDictation",
      keys: [dictationMaxSizeMbSetting.key, dictationMaxDurationSecondsSetting.key],
    },
  ],
  settings: [
    attachmentMaxFilesSetting,
    attachmentMaxPdfPagesSetting,
    attachmentMaxAudioSecondsSetting,
    attachmentInlineCharactersSetting,
    attachmentReadTurnCharactersSetting,
    dictationMaxSizeMbSetting,
    dictationMaxDurationSecondsSetting,
  ],
});

// ---------------------------------------------------------------------------
// Group 4: governance (Automations, Evaluation & Metering Mode)
// ---------------------------------------------------------------------------

export const automationMaxPerUserSetting = defineSetting({
  key: "agent.automation.maxPerUser",
  group: "governance",
  name: "单用户自动化任务上限",
  type: "integer",
  ...intRange(1, 500),
  defaultValue: 50,
  labelKey: "settings.fields.agentAutomationMaxPerUser.label",
  descriptionKey: "settings.fields.agentAutomationMaxPerUser.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const automationMaxConsecutiveFailuresSetting = defineSetting({
  key: "agent.automation.maxConsecutiveFailures",
  group: "governance",
  name: "连续失败自动暂停阈值",
  type: "integer",
  ...intRange(1, 50),
  defaultValue: 5,
  labelKey: "settings.fields.agentAutomationMaxConsecutiveFailures.label",
  descriptionKey: "settings.fields.agentAutomationMaxConsecutiveFailures.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const automationDefaultTimeoutSecondsSetting = defineSetting({
  key: "agent.automation.defaultTimeoutSeconds",
  group: "governance",
  name: "自动化默认执行超时（秒）",
  type: "integer",
  ...intRange(10, 1800),
  defaultValue: 300,
  labelKey: "settings.fields.agentAutomationDefaultTimeoutSeconds.label",
  descriptionKey: "settings.fields.agentAutomationDefaultTimeoutSeconds.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const automationDefaultApprovalTimeoutMinutesSetting = defineSetting({
  key: "agent.automation.defaultApprovalTimeoutMinutes",
  group: "governance",
  name: "自动化默认审批超时（分钟）",
  type: "integer",
  ...intRange(1, 10080),
  defaultValue: 1440,
  labelKey: "settings.fields.agentAutomationDefaultApprovalTimeoutMinutes.label",
  descriptionKey: "settings.fields.agentAutomationDefaultApprovalTimeoutMinutes.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const evaluationJudgeTimeoutSecondsSetting = defineSetting({
  key: "agent.evaluation.judgeTimeoutSeconds",
  group: "governance",
  name: "自动评估单次超时（秒）",
  type: "integer",
  ...intRange(5, 120),
  defaultValue: 15,
  labelKey: "settings.fields.agentEvaluationJudgeTimeoutSeconds.label",
  descriptionKey: "settings.fields.agentEvaluationJudgeTimeoutSeconds.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const evaluationJudgeMaxCharsSetting = defineSetting({
  key: "agent.evaluation.judgeMaxChars",
  group: "governance",
  name: "评估输入输出截断字符数",
  type: "integer",
  ...intRange(512, 16_384),
  defaultValue: 4096,
  labelKey: "settings.fields.agentEvaluationJudgeMaxChars.label",
  descriptionKey: "settings.fields.agentEvaluationJudgeMaxChars.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const evaluationPassThresholdPercentSetting = defineSetting({
  key: "agent.evaluation.passThresholdPercent",
  group: "governance",
  name: "自动评估通过分数线（%）",
  type: "integer",
  ...intRange(1, 100),
  defaultValue: 50,
  labelKey: "settings.fields.agentEvaluationPassThresholdPercent.label",
  descriptionKey: "settings.fields.agentEvaluationPassThresholdPercent.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const evaluationExtraCriteriaSetting = defineSetting({
  key: "agent.evaluation.extraCriteria",
  group: "governance",
  name: "补充评估准则",
  type: "string",
  widget: "textarea",
  schema: z.string().trim().max(2000),
  defaultValue: "",
  labelKey: "settings.fields.agentEvaluationExtraCriteria.label",
  descriptionKey: "settings.fields.agentEvaluationExtraCriteria.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const meteringEnforcementModeSetting = defineSetting({
  key: "agent.metering.enforcementMode",
  group: "governance",
  name: "AI 计量与配额执行模式",
  type: "enum",
  widget: "segmented",
  schema: z.enum(METERING_ENFORCEMENT_MODES),
  options: METERING_ENFORCEMENT_MODES.map((value) => ({
    value,
    labelKey: `settings.fields.agentMeteringEnforcementMode.options.${value}`,
  })),
  defaultValue: "enforce",
  labelKey: "settings.fields.agentMeteringEnforcementMode.label",
  descriptionKey: "settings.fields.agentMeteringEnforcementMode.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const knowledgeChunkStrategySetting = defineSetting({
  key: "agent.knowledge.chunkStrategy",
  group: "knowledge",
  name: "分块策略",
  type: "enum",
  widget: "segmented",
  schema: z.enum(knowledgeChunkStrategies),
  options: knowledgeChunkStrategies.map((value) => ({
    value,
    labelKey: `settings.fields.agentKnowledgeChunkStrategy.options.${value}`,
  })),
  defaultValue: "structure",
  labelKey: "settings.fields.agentKnowledgeChunkStrategy.label",
  descriptionKey: "settings.fields.agentKnowledgeChunkStrategy.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const knowledgeChunkSizeSetting = defineSetting({
  key: "agent.knowledge.chunkSize",
  group: "knowledge",
  name: "子块大小",
  type: "integer",
  ...intRange(32, 4096),
  defaultValue: 512,
  labelKey: "settings.fields.agentKnowledgeChunkSize.label",
  descriptionKey: "settings.fields.agentKnowledgeChunkSize.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const knowledgeChunkOverlapSetting = defineSetting({
  key: "agent.knowledge.chunkOverlap",
  group: "knowledge",
  name: "子块重叠长度",
  type: "integer",
  ...intRange(0, 2048),
  defaultValue: 64,
  labelKey: "settings.fields.agentKnowledgeChunkOverlap.label",
  descriptionKey: "settings.fields.agentKnowledgeChunkOverlap.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const knowledgeParentMaxCharsSetting = defineSetting({
  key: "agent.knowledge.parentMaxChars",
  group: "knowledge",
  name: "父块最大字符数",
  type: "integer",
  ...intRange(400, 8000),
  defaultValue: 2000,
  dependsOn: { key: knowledgeChunkStrategySetting.key, equals: "structure" },
  labelKey: "settings.fields.agentKnowledgeParentMaxChars.label",
  descriptionKey: "settings.fields.agentKnowledgeParentMaxChars.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const knowledgeRetrievalTopKSetting = defineSetting({
  key: "agent.knowledge.retrievalTopK",
  group: "knowledge",
  name: "召回数量",
  type: "integer",
  ...intRange(1, 20),
  defaultValue: 5,
  labelKey: "settings.fields.agentKnowledgeRetrievalTopK.label",
  descriptionKey: "settings.fields.agentKnowledgeRetrievalTopK.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const knowledgeMinScorePercentSetting = defineSetting({
  key: "agent.knowledge.minScorePercent",
  group: "knowledge",
  name: "最低召回分数（%）",
  type: "integer",
  ...intRange(0, 100),
  defaultValue: 0,
  labelKey: "settings.fields.agentKnowledgeMinScorePercent.label",
  descriptionKey: "settings.fields.agentKnowledgeMinScorePercent.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const knowledgeRerankMinScorePercentSetting = defineSetting({
  key: "agent.knowledge.rerankMinScorePercent",
  group: "knowledge",
  name: "最低重排分数（%）",
  type: "integer",
  ...intRange(0, 100),
  defaultValue: 5,
  labelKey: "settings.fields.agentKnowledgeRerankMinScorePercent.label",
  descriptionKey: "settings.fields.agentKnowledgeRerankMinScorePercent.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const knowledgeExcerptMaxCharsSetting = defineSetting({
  key: "agent.knowledge.excerptMaxChars",
  group: "knowledge",
  name: "摘录最大字符数",
  type: "integer",
  ...intRange(100, 8000),
  defaultValue: 2000,
  labelKey: "settings.fields.agentKnowledgeExcerptMaxChars.label",
  descriptionKey: "settings.fields.agentKnowledgeExcerptMaxChars.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const agentKnowledgeSettings = defineSettingGroup({
  id: "knowledge",
  labelKey: "settings.groups.agentKnowledge",
  descriptionKey: "system.settings.groupDescriptions.knowledge",
  sections: [
    {
      id: "chunking",
      titleKey: "system.settings.sections.agentKnowledgeChunking",
      keys: [
        knowledgeChunkStrategySetting.key,
        knowledgeChunkSizeSetting.key,
        knowledgeChunkOverlapSetting.key,
        knowledgeParentMaxCharsSetting.key,
      ],
    },
    {
      id: "retrieval",
      titleKey: "system.settings.sections.agentKnowledgeRetrieval",
      keys: [
        knowledgeRetrievalTopKSetting.key,
        knowledgeMinScorePercentSetting.key,
        knowledgeRerankMinScorePercentSetting.key,
        knowledgeExcerptMaxCharsSetting.key,
      ],
    },
  ],
  settings: [
    knowledgeChunkStrategySetting,
    knowledgeChunkSizeSetting,
    knowledgeChunkOverlapSetting,
    knowledgeParentMaxCharsSetting,
    knowledgeRetrievalTopKSetting,
    knowledgeMinScorePercentSetting,
    knowledgeRerankMinScorePercentSetting,
    knowledgeExcerptMaxCharsSetting,
  ],
});

export const agentGovernanceSettings = defineSettingGroup({
  id: "governance",
  labelKey: "settings.groups.agentGovernance",
  descriptionKey: "system.settings.groupDescriptions.governance",
  sections: [
    {
      id: "automations",
      titleKey: "system.settings.sections.agentAutomations",
      keys: [
        automationMaxPerUserSetting.key,
        automationMaxConsecutiveFailuresSetting.key,
        automationDefaultTimeoutSecondsSetting.key,
        automationDefaultApprovalTimeoutMinutesSetting.key,
      ],
    },
    {
      id: "evaluation",
      titleKey: "system.settings.sections.agentEvaluation",
      keys: [
        evaluationJudgeTimeoutSecondsSetting.key,
        evaluationJudgeMaxCharsSetting.key,
        evaluationPassThresholdPercentSetting.key,
        evaluationExtraCriteriaSetting.key,
      ],
    },
    {
      id: "metering",
      titleKey: "system.settings.sections.agentMetering",
      keys: [meteringEnforcementModeSetting.key],
    },
  ],
  settings: [
    automationMaxPerUserSetting,
    automationMaxConsecutiveFailuresSetting,
    automationDefaultTimeoutSecondsSetting,
    automationDefaultApprovalTimeoutMinutesSetting,
    evaluationJudgeTimeoutSecondsSetting,
    evaluationJudgeMaxCharsSetting,
    evaluationPassThresholdPercentSetting,
    evaluationExtraCriteriaSetting,
    meteringEnforcementModeSetting,
  ],
});
