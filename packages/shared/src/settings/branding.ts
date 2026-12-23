import { z } from "zod";

import { validationMessage } from "../validation";
import { defineSetting, defineSettingGroup } from "./registry";

const imageUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    if (value === "") return true;
    // A public brand can use a same-origin asset or an HTTPS image, without executable URL schemes.
    if (value.startsWith("/") && !value.startsWith("//") && !/[\\\r\n\t]/u.test(value)) return true;
    const url = URL.parse(value);
    return url?.protocol === "https:" && url.username === "" && url.password === "";
  }, validationMessage("validation.brandImageUrl"));

const logo = defineSetting({
  key: "sys.branding.logoUrl",
  group: "branding",
  name: "站点 Logo",
  type: "string",
  schema: imageUrlSchema,
  defaultValue: "",
  labelKey: "settings.fields.logoUrl.label",
  descriptionKey: "settings.fields.logoUrl.description",
  visibility: "public",
  publicName: "logoUrl",
});

const favicon = defineSetting({
  key: "sys.branding.faviconUrl",
  group: "branding",
  name: "站点 Favicon",
  type: "string",
  schema: imageUrlSchema,
  defaultValue: "",
  labelKey: "settings.fields.faviconUrl.label",
  descriptionKey: "settings.fields.faviconUrl.description",
  visibility: "public",
  publicName: "faviconUrl",
});

const loginSubtitle = defineSetting({
  key: "sys.branding.loginSubtitle",
  group: "branding",
  name: "登录页副标题",
  type: "string",
  schema: z.string().trim().max(160),
  defaultValue: "",
  labelKey: "settings.fields.loginSubtitle.label",
  descriptionKey: "settings.fields.loginSubtitle.description",
  visibility: "public",
  publicName: "loginSubtitle",
});

const loginBackground = defineSetting({
  key: "sys.branding.loginBackgroundUrl",
  group: "branding",
  name: "登录背景图片",
  type: "string",
  schema: imageUrlSchema,
  defaultValue: "",
  labelKey: "settings.fields.loginBackgroundUrl.label",
  descriptionKey: "settings.fields.loginBackgroundUrl.description",
  visibility: "public",
  publicName: "loginBackgroundUrl",
});

const footer = defineSetting({
  key: "sys.branding.footerCopyright",
  group: "branding",
  name: "页脚版权",
  type: "string",
  schema: z.string().trim().max(160),
  defaultValue: "",
  labelKey: "settings.fields.footerCopyright.label",
  descriptionKey: "settings.fields.footerCopyright.description",
  visibility: "public",
  publicName: "footerCopyright",
});

const primaryColors = ["default", "blue", "emerald"] as const;
const primaryColor = defineSetting({
  key: "sys.branding.primaryColor",
  group: "branding",
  name: "主题主色",
  type: "enum",
  widget: "segmented",
  schema: z.enum(primaryColors),
  options: primaryColors.map((value) => ({
    value,
    labelKey: `settings.fields.primaryColor.options.${value}`,
  })),
  defaultValue: "default",
  labelKey: "settings.fields.primaryColor.label",
  descriptionKey: "settings.fields.primaryColor.description",
  visibility: "public",
  publicName: "primaryColor",
});

const radiusPresets = ["default", "compact", "rounded"] as const;
const radius = defineSetting({
  key: "sys.branding.radiusPreset",
  group: "branding",
  name: "圆角预设",
  type: "enum",
  widget: "segmented",
  schema: z.enum(radiusPresets),
  options: radiusPresets.map((value) => ({
    value,
    labelKey: `settings.fields.radiusPreset.options.${value}`,
  })),
  defaultValue: "default",
  labelKey: "settings.fields.radiusPreset.label",
  descriptionKey: "settings.fields.radiusPreset.description",
  visibility: "public",
  publicName: "radiusPreset",
});

export const brandingSettings = defineSettingGroup({
  id: "branding",
  labelKey: "settings.groups.branding",
  descriptionKey: "system.settings.groupDescriptions.branding",
  sections: [
    {
      id: "identity",
      titleKey: "system.settings.sections.brandingIdentity",
      keys: ["sys.branding.logoUrl", "sys.branding.faviconUrl", "sys.branding.footerCopyright"],
    },
    {
      id: "login",
      titleKey: "system.settings.sections.brandingLogin",
      keys: ["sys.branding.loginSubtitle", "sys.branding.loginBackgroundUrl"],
    },
    {
      id: "theme",
      titleKey: "system.settings.sections.brandingTheme",
      keys: ["sys.branding.primaryColor", "sys.branding.radiusPreset"],
    },
  ],
  settings: [logo, favicon, loginSubtitle, loginBackground, footer, primaryColor, radius],
});
