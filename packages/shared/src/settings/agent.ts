import { z } from "zod";

import { defineSetting, defineSettingGroup } from "./registry";

export const METERING_ENFORCEMENT_MODES = ["off", "observe", "enforce"] as const;
export type MeteringEnforcementMode = (typeof METERING_ENFORCEMENT_MODES)[number];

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

export const agentSettings = defineSettingGroup({
  id: "agent",
  labelKey: "settings.groups.agent",
  descriptionKey: "system.settings.groupDescriptions.agent",
  settings: [chatEnabledSetting, allowSessionModelOverrideSetting],
});

export const meteringEnforcementModeSetting = defineSetting({
  key: "agent.metering.enforcementMode",
  group: "metering",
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

export const agentMeteringSettings = defineSettingGroup({
  id: "metering",
  labelKey: "settings.groups.agentMetering",
  settings: [meteringEnforcementModeSetting],
});
