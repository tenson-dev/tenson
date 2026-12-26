import { z } from "zod";

import { defineSetting, defineSettingGroup } from "./registry";

function alertSetting(
  field: string,
  name: string,
  defaultValue: number,
  min: number,
  max = 2_147_483_647,
) {
  return defineSetting({
    key: `sys.webhook.${field}`,
    group: "webhook",
    name,
    type: "integer",
    schema: z.int().min(min).max(max),
    numberRange: { min, max },
    defaultValue,
    labelKey: `settings.fields.${field}.label`,
    descriptionKey: `settings.fields.${field}.description`,
    readPolicy: "strict-db",
  });
}

export const webhookAlertSettings = {
  windowMinutes: alertSetting("alertWindowMinutes", "Webhook 告警窗口（分钟）", 60, 1),
  failureRateThreshold: alertSetting(
    "alertFailureRateThreshold",
    "Webhook 失败率阈值（%）",
    50,
    0,
    100,
  ),
  minDeliveries: alertSetting("alertMinDeliveries", "Webhook 最小投递样本数", 5, 1),
  cooldownMinutes: alertSetting("alertCooldownMinutes", "Webhook 告警冷却时间（分钟）", 60, 1),
};
export const webhookSettings = defineSettingGroup({
  id: "webhook",
  labelKey: "settings.groups.webhook",
  settings: Object.values(webhookAlertSettings),
});
