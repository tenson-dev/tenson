import { z } from "zod";

import { validationMessage } from "../validation";
import { defineSetting, defineSettingGroup } from "./registry";

const passwordMinLength = 8;
const lengthRangeMessage = validationMessage("validation.passwordMinLengthRange");

export const passwordMinLengthSetting = defineSetting({
  key: "sys.user.initPasswordMinLength",
  group: "security",
  name: "用户密码最小长度",
  type: "integer",
  schema: z
    .int(lengthRangeMessage)
    .min(passwordMinLength, lengthRangeMessage)
    .max(64, lengthRangeMessage),
  defaultValue: passwordMinLength,
  labelKey: "settings.fields.passwordMinLength.label",
  descriptionKey: "settings.fields.passwordMinLength.description",
  visibility: "public",
  publicName: "passwordMinLength",
});

export const securitySettings = defineSettingGroup({
  id: "security",
  labelKey: "settings.groups.security",
  settings: [passwordMinLengthSetting],
});
