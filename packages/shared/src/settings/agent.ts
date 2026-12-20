import { z } from "zod";

import { defineSetting, defineSettingGroup } from "./registry";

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
  settings: [allowSessionModelOverrideSetting],
});
