import type { DataScope } from "../../data-scope";
import { CRON_PRESETS, type CronPresetExpression } from "../../jobs";
import { AUDIT_ACTION_MODULES, PERMISSION_CATALOG, type PermissionCode } from "../../permissions";
import validation from "./validation/zh-CN";

export default {
  permissions: Object.fromEntries(
    PERMISSION_CATALOG.map(({ code, name }) => [code, name]),
  ) as Record<PermissionCode, string>,
  auditModules: Object.fromEntries(AUDIT_ACTION_MODULES.map(({ value, label }) => [value, label])),
  cronPresets: Object.fromEntries(
    CRON_PRESETS.map(({ expression, label, description }) => [expression, { label, description }]),
  ) as Record<CronPresetExpression, { label: string; description: string }>,
  dataScopes: {
    ALL: "全部数据",
    CUSTOM: "自定义部门",
    DEPT: "仅本部门",
    DEPT_AND_CHILD: "本部门及以下",
    SELF: "仅本人",
  } satisfies Record<DataScope, string>,
  validation,
};
