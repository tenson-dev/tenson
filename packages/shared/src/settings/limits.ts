import { z } from "zod";

import { validationMessage } from "../validation";
import { defineSetting, defineSettingGroup } from "./registry";

const exportMaxRowsRange = validationMessage("validation.exportMaxRowsRange");
const storageMaxBytesRange = validationMessage("validation.storageMaxBytesRange");

export const exportMaxRowsSetting = defineSetting({
  key: "sys.export.maxRows",
  group: "limits",
  name: "单次导出最大行数",
  type: "integer",
  schema: z.int(exportMaxRowsRange).min(0, exportMaxRowsRange),
  defaultValue: 0,
  labelKey: "settings.fields.exportMaxRows.label",
  descriptionKey: "settings.fields.exportMaxRows.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const storageMaxBytesSetting = defineSetting({
  key: "sys.storage.maxBytes",
  group: "limits",
  name: "受控文件存储容量上限",
  type: "integer",
  widget: "bytes",
  schema: z.int(storageMaxBytesRange).min(0, storageMaxBytesRange),
  defaultValue: 0,
  labelKey: "settings.fields.storageMaxBytes.label",
  descriptionKey: "settings.fields.storageMaxBytes.description",
  visibility: "internal",
  readPolicy: "strict-db",
});

export const limitsSettings = defineSettingGroup({
  id: "limits",
  labelKey: "settings.groups.limits",
  descriptionKey: "system.settings.groupDescriptions.limits",
  settings: [exportMaxRowsSetting, storageMaxBytesSetting],
});
