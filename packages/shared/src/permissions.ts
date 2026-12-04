export const PERMISSIONS = {
  SYSTEM_USER_LIST: "system:user:list",
  SYSTEM_USER_CREATE: "system:user:create",
  SYSTEM_USER_UPDATE: "system:user:update",
  SYSTEM_USER_DELETE: "system:user:delete",
  SYSTEM_USER_RESET_PASSWORD: "system:user:reset-password",
  SYSTEM_USER_IMPERSONATE: "system:user:impersonate",
  SYSTEM_USER_VIEW_PHONE: "system:user:view-phone",
  SYSTEM_ROLE_LIST: "system:role:list",
  SYSTEM_ROLE_CREATE: "system:role:create",
  SYSTEM_ROLE_UPDATE: "system:role:update",
  SYSTEM_ROLE_DELETE: "system:role:delete",
  SYSTEM_DEPT_LIST: "system:dept:list",
  SYSTEM_DEPT_CREATE: "system:dept:create",
  SYSTEM_DEPT_UPDATE: "system:dept:update",
  SYSTEM_DEPT_DELETE: "system:dept:delete",
} as const;

export type PermissionCode = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
