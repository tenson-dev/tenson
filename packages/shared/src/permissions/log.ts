import { definePermissionModule, PERMISSION_TYPES } from "./registry";

const LOG_PERMISSIONS = {
  LOG: "log",
  LOG_AUDIT_LIST: "log:audit:list",
  LOG_AUDIT_EXPORT: "log:audit:export",
  LOG_LOGIN_LIST: "log:login:list",
  LOG_LOGIN_EXPORT: "log:login:export",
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
      code: LOG_PERMISSIONS.LOG_AUDIT_EXPORT,
      parentCode: LOG_PERMISSIONS.LOG_AUDIT_LIST,
      type: PERMISSION_TYPES.ACTION,
      routeKey: null,
      icon: null,
      sortOrder: 10,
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
    {
      code: LOG_PERMISSIONS.LOG_LOGIN_EXPORT,
      parentCode: LOG_PERMISSIONS.LOG_LOGIN_LIST,
      type: PERMISSION_TYPES.ACTION,
      routeKey: null,
      icon: null,
      sortOrder: 10,
    },
  ],
});
