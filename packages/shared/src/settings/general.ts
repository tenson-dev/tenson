import { z } from "zod";

import { DEFAULT_LOCALE, DEFAULT_TIMEZONE, isTimeZone, SUPPORTED_LOCALES } from "../i18n";
import { validationMessage } from "../validation";
import { defineSetting, defineSettingGroup } from "./registry";

export const siteNameSetting = defineSetting({
  key: "sys.name",
  group: "general",
  name: "站点名称",
  type: "string",
  schema: z
    .string()
    .trim()
    .min(1, validationMessage("validation.siteNameRequired"))
    .max(60, validationMessage("validation.siteNameMax")),
  defaultValue: "Tenson",
  labelKey: "settings.fields.siteName.label",
  descriptionKey: "settings.fields.siteName.description",
  visibility: "public",
  publicName: "siteName",
});

export const defaultLocaleSetting = defineSetting({
  key: "sys.i18n.defaultLocale",
  group: "general",
  name: "全局默认语言",
  type: "enum",
  schema: z.enum(SUPPORTED_LOCALES),
  options: SUPPORTED_LOCALES.map((value) => ({
    value,
    labelKey: `settings.fields.defaultLocale.options.${value}`,
  })),
  defaultValue: DEFAULT_LOCALE,
  labelKey: "settings.fields.defaultLocale.label",
  descriptionKey: "settings.fields.defaultLocale.description",
  visibility: "public",
  publicName: "defaultLocale",
});

export const defaultTimezoneSetting = defineSetting({
  key: "sys.i18n.defaultTimezone",
  group: "general",
  name: "全局默认时区",
  type: "string",
  widget: "timezone",
  schema: z.string().refine(isTimeZone, validationMessage("validation.invalidTimeZone")),
  defaultValue: DEFAULT_TIMEZONE,
  labelKey: "settings.fields.defaultTimezone.label",
  descriptionKey: "settings.fields.defaultTimezone.description",
  visibility: "public",
  publicName: "defaultTimezone",
});

export const generalSettings = defineSettingGroup({
  id: "general",
  labelKey: "settings.groups.general",
  descriptionKey: "system.settings.groupDescriptions.general",
  settings: [siteNameSetting, defaultLocaleSetting, defaultTimezoneSetting],
});
