import { z } from "zod";

import { validationMessage } from "../validation";
import { defineSetting, defineSettingGroup } from "./registry";

const exportDaysRange = validationMessage("validation.exportRetentionDaysRange");
const retentionDaysRange = validationMessage("validation.retentionDaysRange");
const coldArchivePrefixFormat = validationMessage("validation.logColdArchivePrefixFormat");
const retentionDaysSchema = z
  .int(retentionDaysRange)
  .min(0, retentionDaysRange)
  .max(3_650, retentionDaysRange);

export const exportRetentionDaysSetting = defineSetting({
  key: "sys.export.retentionDays",
  group: "retention",
  name: "导出文件保留天数",
  type: "integer",
  schema: z.int(exportDaysRange).min(1, exportDaysRange).max(365, exportDaysRange),
  defaultValue: 7,
  labelKey: "settings.fields.exportRetentionDays.label",
  descriptionKey: "settings.fields.exportRetentionDays.description",
  visibility: "internal",
  readPolicy: "cached-fallback",
});

export const logRetentionDaysSettings = {
  audit: defineSetting({
    key: "sys.log.auditRetentionDays",
    group: "retention",
    name: "操作审计日志保留天数",
    type: "integer",
    schema: retentionDaysSchema,
    defaultValue: 180,
    labelKey: "settings.fields.auditRetentionDays.label",
    descriptionKey: "settings.fields.auditRetentionDays.description",
    visibility: "internal",
    readPolicy: "strict-db",
  }),
  login: defineSetting({
    key: "sys.log.loginRetentionDays",
    group: "retention",
    name: "登录日志保留天数",
    type: "integer",
    schema: retentionDaysSchema,
    defaultValue: 90,
    labelKey: "settings.fields.loginRetentionDays.label",
    descriptionKey: "settings.fields.loginRetentionDays.description",
    visibility: "internal",
    readPolicy: "strict-db",
  }),
  job: defineSetting({
    key: "sys.log.jobRetentionDays",
    group: "retention",
    name: "任务日志保留天数",
    type: "integer",
    schema: retentionDaysSchema,
    defaultValue: 30,
    labelKey: "settings.fields.jobRetentionDays.label",
    descriptionKey: "settings.fields.jobRetentionDays.description",
    visibility: "internal",
    readPolicy: "strict-db",
  }),
};

export const notificationRetentionDaysSettings = {
  inbox: defineSetting({
    key: "sys.notification.retentionDays",
    group: "retention",
    name: "个人通知保留天数",
    type: "integer",
    schema: retentionDaysSchema,
    numberRange: { min: 0, max: 3_650, step: 1 },
    defaultValue: 90,
    labelKey: "settings.fields.notificationRetentionDays.label",
    descriptionKey: "settings.fields.notificationRetentionDays.description",
    visibility: "internal",
    readPolicy: "strict-db",
  }),
  delivery: defineSetting({
    key: "sys.notification.deliveryRetentionDays",
    group: "retention",
    name: "通知投递记录保留天数",
    type: "integer",
    schema: retentionDaysSchema,
    numberRange: { min: 0, max: 3_650, step: 1 },
    defaultValue: 30,
    labelKey: "settings.fields.notificationDeliveryRetentionDays.label",
    descriptionKey: "settings.fields.notificationDeliveryRetentionDays.description",
    visibility: "internal",
    readPolicy: "strict-db",
  }),
};

export const agentRetentionDaysSettings = {
  runs: defineSetting({
    key: "agent.retention.runsDays",
    group: "retention",
    name: "智能体运行记录保留天数",
    type: "integer",
    schema: retentionDaysSchema,
    numberRange: { min: 0, max: 3_650, step: 1 },
    defaultValue: 0,
    labelKey: "settings.fields.agentRunsRetentionDays.label",
    descriptionKey: "settings.fields.agentRunsRetentionDays.description",
    visibility: "internal",
    readPolicy: "strict-db",
  }),
  evaluations: defineSetting({
    key: "agent.retention.evaluationsDays",
    group: "retention",
    name: "智能体评估记录保留天数",
    type: "integer",
    schema: retentionDaysSchema,
    numberRange: { min: 0, max: 3_650, step: 1 },
    defaultValue: 0,
    labelKey: "settings.fields.agentEvaluationsRetentionDays.label",
    descriptionKey: "settings.fields.agentEvaluationsRetentionDays.description",
    visibility: "internal",
    readPolicy: "strict-db",
  }),
  archivedThreads: defineSetting({
    key: "agent.retention.archivedThreadsDays",
    group: "retention",
    name: "已归档对话保留天数",
    type: "integer",
    schema: retentionDaysSchema,
    numberRange: { min: 0, max: 3_650, step: 1 },
    defaultValue: 0,
    labelKey: "settings.fields.agentArchivedThreadsRetentionDays.label",
    descriptionKey: "settings.fields.agentArchivedThreadsRetentionDays.description",
    visibility: "internal",
    readPolicy: "strict-db",
  }),
};

export const logColdArchiveEnabledSetting = defineSetting({
  key: "sys.log.coldArchiveEnabled",
  group: "retention",
  name: "日志删除前冷归档",
  type: "boolean",
  schema: z.boolean(),
  defaultValue: false,
  labelKey: "settings.fields.logColdArchiveEnabled.label",
  descriptionKey: "settings.fields.logColdArchiveEnabled.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const logColdArchivePrefixSetting = defineSetting({
  key: "sys.log.coldArchivePrefix",
  group: "retention",
  name: "日志冷归档对象前缀",
  type: "string",
  schema: z
    .string()
    .trim()
    .min(1, coldArchivePrefixFormat)
    .max(120, coldArchivePrefixFormat)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9/_-]*[a-zA-Z0-9]$/, coldArchivePrefixFormat)
    .refine((value) => !value.includes("//") && !value.includes(".."), coldArchivePrefixFormat),
  defaultValue: "archives/logs",
  labelKey: "settings.fields.logColdArchivePrefix.label",
  descriptionKey: "settings.fields.logColdArchivePrefix.description",
  visibility: "internal",
  readPolicy: "strict-db",
  dependsOn: { key: "sys.log.coldArchiveEnabled", equals: true },
});

export const retentionSettings = defineSettingGroup({
  id: "retention",
  labelKey: "settings.groups.retention",
  descriptionKey: "system.settings.groupDescriptions.retention",
  sections: [
    {
      id: "periods",
      titleKey: "system.settings.sections.retentionPeriods",
      keys: [
        "sys.export.retentionDays",
        "sys.log.auditRetentionDays",
        "sys.log.loginRetentionDays",
        "sys.log.jobRetentionDays",
        notificationRetentionDaysSettings.inbox.key,
        notificationRetentionDaysSettings.delivery.key,
      ],
    },
    {
      id: "agent",
      titleKey: "system.settings.sections.retentionAgent",
      keys: [
        agentRetentionDaysSettings.runs.key,
        agentRetentionDaysSettings.evaluations.key,
        agentRetentionDaysSettings.archivedThreads.key,
      ],
    },
    {
      id: "archive",
      titleKey: "system.settings.sections.retentionArchive",
      keys: ["sys.log.coldArchiveEnabled", "sys.log.coldArchivePrefix"],
    },
  ],
  settings: [
    exportRetentionDaysSetting,
    ...Object.values(logRetentionDaysSettings),
    ...Object.values(notificationRetentionDaysSettings),
    ...Object.values(agentRetentionDaysSettings),
    logColdArchiveEnabledSetting,
    logColdArchivePrefixSetting,
  ],
});
