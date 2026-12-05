export const SUPER_ADMIN_ROLE_CODE = "super_admin" as const;

export const PERMISSION_TYPES = {
  DIR: "DIR",
  MENU: "MENU",
  ACTION: "ACTION",
} as const;

export const PERMISSION_TYPE_VALUES = [
  PERMISSION_TYPES.DIR,
  PERMISSION_TYPES.MENU,
  PERMISSION_TYPES.ACTION,
] as const;

export type PermissionType = (typeof PERMISSION_TYPE_VALUES)[number];

export const PERMISSIONS = {
  SYSTEM: "system",

  SYSTEM_DEPT_LIST: "system:dept:list",
  SYSTEM_DEPT_CREATE: "system:dept:create",
  SYSTEM_DEPT_UPDATE: "system:dept:update",
  SYSTEM_DEPT_DELETE: "system:dept:delete",

  SYSTEM_ROLE_LIST: "system:role:list",
  SYSTEM_ROLE_CREATE: "system:role:create",
  SYSTEM_ROLE_UPDATE: "system:role:update",
  SYSTEM_ROLE_DELETE: "system:role:delete",

  SYSTEM_USER_LIST: "system:user:list",
  SYSTEM_USER_CREATE: "system:user:create",
  SYSTEM_USER_UPDATE: "system:user:update",
  SYSTEM_USER_DELETE: "system:user:delete",
  SYSTEM_USER_RESET_PASSWORD: "system:user:reset-password",
  SYSTEM_USER_IMPERSONATE: "system:user:impersonate",
  SYSTEM_USER_VIEW_PHONE: "system:user:view-phone",
} as const;

export type PermissionCode = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSION_CODES: readonly PermissionCode[] = Object.values(PERMISSIONS);

export interface PermissionCatalogEntry {
  code: PermissionCode;
  parentCode: PermissionCode | null;
  name: string;
  type: PermissionType;
  routeKey: string | null;
  icon: string | null;
  sortOrder: number;
}

/**
 * Code-owned single source of truth for all Permission definitions (ADR-0005).
 * Ordered parent-before-child so the idempotent seed resolves parent references in one pass.
 */
export const PERMISSION_CATALOG: readonly PermissionCatalogEntry[] = [
  {
    code: PERMISSIONS.SYSTEM,
    parentCode: null,
    name: "系统管理",
    type: PERMISSION_TYPES.DIR,
    routeKey: "/system",
    icon: "settings",
    sortOrder: 10,
  },
  {
    code: PERMISSIONS.SYSTEM_DEPT_LIST,
    parentCode: PERMISSIONS.SYSTEM,
    name: "部门管理",
    type: PERMISSION_TYPES.MENU,
    routeKey: "/system/departments",
    icon: "building",
    sortOrder: 10,
  },
  {
    code: PERMISSIONS.SYSTEM_DEPT_CREATE,
    parentCode: PERMISSIONS.SYSTEM_DEPT_LIST,
    name: "新增部门",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 10,
  },
  {
    code: PERMISSIONS.SYSTEM_DEPT_UPDATE,
    parentCode: PERMISSIONS.SYSTEM_DEPT_LIST,
    name: "编辑部门",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 20,
  },
  {
    code: PERMISSIONS.SYSTEM_DEPT_DELETE,
    parentCode: PERMISSIONS.SYSTEM_DEPT_LIST,
    name: "删除部门",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 30,
  },
  {
    code: PERMISSIONS.SYSTEM_ROLE_LIST,
    parentCode: PERMISSIONS.SYSTEM,
    name: "角色管理",
    type: PERMISSION_TYPES.MENU,
    routeKey: "/system/roles",
    icon: "shield",
    sortOrder: 20,
  },
  {
    code: PERMISSIONS.SYSTEM_ROLE_CREATE,
    parentCode: PERMISSIONS.SYSTEM_ROLE_LIST,
    name: "新增角色",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 10,
  },
  {
    code: PERMISSIONS.SYSTEM_ROLE_UPDATE,
    parentCode: PERMISSIONS.SYSTEM_ROLE_LIST,
    name: "编辑角色",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 20,
  },
  {
    code: PERMISSIONS.SYSTEM_ROLE_DELETE,
    parentCode: PERMISSIONS.SYSTEM_ROLE_LIST,
    name: "删除角色",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 30,
  },
  {
    code: PERMISSIONS.SYSTEM_USER_LIST,
    parentCode: PERMISSIONS.SYSTEM,
    name: "用户管理",
    type: PERMISSION_TYPES.MENU,
    routeKey: "/system/users",
    icon: "users",
    sortOrder: 30,
  },
  {
    code: PERMISSIONS.SYSTEM_USER_CREATE,
    parentCode: PERMISSIONS.SYSTEM_USER_LIST,
    name: "新增用户",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 10,
  },
  {
    code: PERMISSIONS.SYSTEM_USER_UPDATE,
    parentCode: PERMISSIONS.SYSTEM_USER_LIST,
    name: "编辑用户",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 20,
  },
  {
    code: PERMISSIONS.SYSTEM_USER_DELETE,
    parentCode: PERMISSIONS.SYSTEM_USER_LIST,
    name: "删除用户",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 30,
  },
  {
    code: PERMISSIONS.SYSTEM_USER_RESET_PASSWORD,
    parentCode: PERMISSIONS.SYSTEM_USER_LIST,
    name: "重置密码",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 40,
  },
  {
    code: PERMISSIONS.SYSTEM_USER_IMPERSONATE,
    parentCode: PERMISSIONS.SYSTEM_USER_LIST,
    name: "模拟登录",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 50,
  },
  {
    code: PERMISSIONS.SYSTEM_USER_VIEW_PHONE,
    parentCode: PERMISSIONS.SYSTEM_USER_LIST,
    name: "查看明文手机号",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 60,
  },
] as const;

export type PermissionCheckMode = "ALL" | "ANY";

export function hasPermissions(
  heldPermissions: readonly string[],
  isSuperAdmin: boolean,
  required: PermissionCode | readonly PermissionCode[],
  mode: PermissionCheckMode = "ALL",
): boolean {
  if (isSuperAdmin) {
    return true;
  }
  const requiredList = Array.isArray(required) ? required : [required];
  if (requiredList.length === 0) {
    return true;
  }
  const heldSet = new Set(heldPermissions);
  return mode === "ANY"
    ? requiredList.some((code) => heldSet.has(code))
    : requiredList.every((code) => heldSet.has(code));
}
