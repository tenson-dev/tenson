import { z } from "zod";

import { validationMessage } from "../validation";
import { defineSetting, defineSettingGroup } from "./registry";

const passwordMinLength = 8;
const lengthRangeMessage = validationMessage("validation.passwordMinLengthRange");

export const passwordMinLengthSetting = defineSetting({
  key: "sys.user.initPasswordMinLength",
  sensitive: false,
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

function definePasswordRule(rule: "Uppercase" | "Lowercase" | "Symbol", name: string) {
  return defineSetting({
    key: `sys.user.passwordRequire${rule}`,
    sensitive: false,
    group: "security",
    name,
    type: "boolean",
    schema: z.boolean(),
    defaultValue: false,
    labelKey: `settings.fields.passwordRequire${rule}.label`,
    descriptionKey: `settings.fields.passwordRequire${rule}.description`,
  });
}

export const passwordRequireUppercaseSetting = definePasswordRule("Uppercase", "密码要求大写字母");
export const passwordRequireLowercaseSetting = definePasswordRule("Lowercase", "密码要求小写字母");
export const passwordRequireSymbolSetting = definePasswordRule("Symbol", "密码要求符号");

export const MAX_PASSWORD_HISTORY = 24;

export const passwordHistorySetting = defineSetting({
  key: "sys.user.passwordHistory",
  sensitive: false,
  group: "security",
  name: "密码防复用次数",
  type: "integer",
  schema: z.int().min(0).max(MAX_PASSWORD_HISTORY),
  defaultValue: 0,
  labelKey: "settings.fields.passwordHistory.label",
  descriptionKey: "settings.fields.passwordHistory.description",
});

export const passwordExpiryDaysSetting = defineSetting({
  key: "sys.user.passwordExpiryDays",
  sensitive: false,
  group: "security",
  name: "密码有效天数",
  type: "integer",
  schema: z.int().min(0).max(3650),
  defaultValue: 0,
  labelKey: "settings.fields.passwordExpiryDays.label",
  descriptionKey: "settings.fields.passwordExpiryDays.description",
});

export const MFA_POLICY_VALUES = ["off", "optional", "required_all", "required_roles"] as const;
export type MfaPolicy = (typeof MFA_POLICY_VALUES)[number];

const mfaRequiredRolesMessage = validationMessage("validation.mfaRequiredRolesFormat");

export const mfaPolicySetting = defineSetting({
  key: "sys.security.mfaPolicy",
  group: "security",
  name: "多因素认证（MFA）策略",
  type: "enum",
  schema: z.enum(MFA_POLICY_VALUES),
  options: [
    { value: "off", labelKey: "settings.fields.mfaPolicy.options.off" },
    { value: "optional", labelKey: "settings.fields.mfaPolicy.options.optional" },
    { value: "required_all", labelKey: "settings.fields.mfaPolicy.options.required_all" },
    { value: "required_roles", labelKey: "settings.fields.mfaPolicy.options.required_roles" },
  ],
  defaultValue: "optional",
  labelKey: "settings.fields.mfaPolicy.label",
  descriptionKey: "settings.fields.mfaPolicy.description",
  visibility: "public",
  publicName: "mfaPolicy",
});

export const mfaRequiredRolesSetting = defineSetting({
  key: "sys.security.mfaRequiredRoles",
  group: "security",
  name: "强制启用 MFA 的角色",
  type: "string",
  widget: "role-codes",
  schema: z
    .string()
    .trim()
    .max(500, mfaRequiredRolesMessage)
    .regex(/^(?:|[a-zA-Z0-9_-]{2,64}(?:\s*,\s*[a-zA-Z0-9_-]{2,64})*)$/, mfaRequiredRolesMessage)
    .transform((raw) =>
      Array.from(
        new Set(
          raw
            .split(",")
            .map((code) => code.trim().toLowerCase())
            .filter((code) => code.length > 0),
        ),
      ).join(","),
    ),
  defaultValue: "",
  labelKey: "settings.fields.mfaRequiredRoles.label",
  descriptionKey: "settings.fields.mfaRequiredRoles.description",
  dependsOn: { key: "sys.security.mfaPolicy", equals: "required_roles" },
});

export function parseMfaRequiredRoles(raw: string): Set<string> {
  return new Set(
    raw
      .split(",")
      .map((code) => code.trim().toLowerCase())
      .filter((code) => code.length > 0),
  );
}

export const securitySettings = defineSettingGroup({
  id: "security",
  labelKey: "settings.groups.security",
  descriptionKey: "system.settings.groupDescriptions.security",
  sections: [
    {
      id: "password",
      titleKey: "system.settings.sections.securityPassword",
      keys: [
        "sys.user.initPasswordMinLength",
        "sys.user.passwordRequireUppercase",
        "sys.user.passwordRequireLowercase",
        "sys.user.passwordRequireSymbol",
        "sys.user.passwordHistory",
        "sys.user.passwordExpiryDays",
      ],
    },
    {
      id: "mfa",
      titleKey: "system.settings.sections.securityMfa",
      keys: ["sys.security.mfaPolicy", "sys.security.mfaRequiredRoles"],
    },
  ],
  settings: [
    passwordMinLengthSetting,
    passwordRequireUppercaseSetting,
    passwordRequireLowercaseSetting,
    passwordRequireSymbolSetting,
    passwordHistorySetting,
    passwordExpiryDaysSetting,
    mfaPolicySetting,
    mfaRequiredRolesSetting,
  ],
});
