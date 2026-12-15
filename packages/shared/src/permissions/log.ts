import { definePermissionModule, PERMISSION_TYPES } from "./registry";

const LOG_PERMISSIONS = {
  LOG: "log",
  LOG_AUDIT_LIST: "log:audit:list",
  LOG_LOGIN_LIST: "log:login:list",
} as const;

export const logPermissionModule = definePermissionModule({
  id: "log",
  permissions: LOG_PERMISSIONS,
  entries: [
    {
      code: LOG_PERMISSIONS.LOG,
      parentCode: null,
      type: PERMISSION_TYPES.DIR,
      routeKey: "/logs",
      icon: "file-text",
      sortOrder: 20,
    },
    {
      code: LOG_PERMISSIONS.LOG_AUDIT_LIST,
      parentCode: LOG_PERMISSIONS.LOG,
      type: PERMISSION_TYPES.MENU,
      routeKey: "/logs/audit",
      icon: "history",
      sortOrder: 10,
      menuKeywordKey: "kwAudit",
    },
    {
      code: LOG_PERMISSIONS.LOG_LOGIN_LIST,
      parentCode: LOG_PERMISSIONS.LOG,
      type: PERMISSION_TYPES.MENU,
      routeKey: "/logs/login",
      icon: "log-in",
      sortOrder: 20,
      menuKeywordKey: "kwLogin",
    },
  ],
});
