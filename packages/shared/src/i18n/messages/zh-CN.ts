import type { DataScope } from "../../data-scope";
import { CRON_PRESETS } from "../../jobs";
import { AUDIT_ACTION_MODULES, PERMISSION_CATALOG, type PermissionCode } from "../../permissions";

export default {
  permissions: Object.fromEntries(
    PERMISSION_CATALOG.map(({ code, name }) => [code, name]),
  ) as Record<PermissionCode, string>,
  auditModules: Object.fromEntries(AUDIT_ACTION_MODULES.map(({ value, label }) => [value, label])),
  cronPresets: Object.fromEntries(
    CRON_PRESETS.map(({ expression, label, description }) => [expression, { label, description }]),
  ),
  dataScopes: {
    ALL: "全部数据",
    CUSTOM: "自定义部门",
    DEPT: "仅本部门",
    DEPT_AND_CHILD: "本部门及以下",
    SELF: "仅本人",
  } satisfies Record<DataScope, string>,
  validation: {
    preferencesRequired: "至少提供一项偏好设置",
    invalidTimeZone: "请选择有效的 IANA 时区",
  },
};
