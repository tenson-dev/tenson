import { z } from "zod";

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
  defaultValue: "TanStack Admin",
  labelKey: "settings.fields.siteName.label",
  descriptionKey: "settings.fields.siteName.description",
  visibility: "public",
  publicName: "siteName",
});

export const generalSettings = defineSettingGroup({
  id: "general",
  labelKey: "settings.groups.general",
  settings: [siteNameSetting],
});
