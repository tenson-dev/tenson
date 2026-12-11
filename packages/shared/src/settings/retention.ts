import { z } from "zod";

import { validationMessage } from "../validation";
import { defineSetting, defineSettingGroup } from "./registry";

const exportDaysRange = validationMessage("validation.exportRetentionDaysRange");
const logDaysRange = validationMessage("validation.logRetentionDaysRange");
const logRetentionSchema = z.int(logDaysRange).min(0, logDaysRange).max(3_650, logDaysRange);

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
    schema: logRetentionSchema,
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
    schema: logRetentionSchema,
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
    schema: logRetentionSchema,
    defaultValue: 30,
    labelKey: "settings.fields.jobRetentionDays.label",
    descriptionKey: "settings.fields.jobRetentionDays.description",
    visibility: "internal",
    readPolicy: "strict-db",
  }),
};

export const retentionSettings = defineSettingGroup({
  id: "retention",
  labelKey: "settings.groups.retention",
  settings: [exportRetentionDaysSetting, ...Object.values(logRetentionDaysSettings)],
});
