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
  SYSTEM_USER_EXPORT: "system:user:export",
  SYSTEM_USER_IMPORT: "system:user:import",

  SYSTEM_DICT_LIST: "system:dict:list",
  SYSTEM_DICT_CREATE: "system:dict:create",
  SYSTEM_DICT_UPDATE: "system:dict:update",
  SYSTEM_DICT_DELETE: "system:dict:delete",
  SYSTEM_DICT_REFRESH: "system:dict:refresh",

  SYSTEM_CONFIG_LIST: "system:config:list",
  SYSTEM_CONFIG_CREATE: "system:config:create",
  SYSTEM_CONFIG_UPDATE: "system:config:update",
  SYSTEM_CONFIG_DELETE: "system:config:delete",

  SYSTEM_SETTING_READ: "system:setting:read",
  SYSTEM_SETTING_UPDATE: "system:setting:update",

  SYSTEM_NOTICE_LIST: "system:notice:list",
  SYSTEM_NOTICE_CREATE: "system:notice:create",
  SYSTEM_NOTICE_UPDATE: "system:notice:update",
  SYSTEM_NOTICE_DELETE: "system:notice:delete",
  SYSTEM_NOTICE_PUBLISH: "system:notice:publish",

  SYSTEM_FILE_LIST: "system:file:list",
  SYSTEM_FILE_UPLOAD: "system:file:upload",
  SYSTEM_FILE_DOWNLOAD: "system:file:download",

  EXAMPLE_ATTACHMENT_READ: "example:attachment:read",
  EXAMPLE_ATTACHMENT_CREATE: "example:attachment:create",

  LOG: "log",
  LOG_AUDIT_LIST: "log:audit:list",
  LOG_LOGIN_LIST: "log:login:list",

  MONITOR: "monitor",
  MONITOR_ONLINE_LIST: "monitor:online:list",
  MONITOR_ONLINE_REVOKE: "monitor:online:revoke",
  MONITOR_CACHE_LIST: "monitor:cache:list",
  MONITOR_CACHE_DELETE: "monitor:cache:delete",
  MONITOR_SERVER_VIEW: "monitor:server:view",
  MONITOR_JOB_LIST: "monitor:job:list",
  MONITOR_JOB_CREATE: "monitor:job:create",
  MONITOR_JOB_UPDATE: "monitor:job:update",
  MONITOR_JOB_DELETE: "monitor:job:delete",
  MONITOR_JOB_RUN: "monitor:job:run",
  MONITOR_JOB_LOG_LIST: "monitor:job-log:list",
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
  {
    code: PERMISSIONS.SYSTEM_USER_EXPORT,
    parentCode: PERMISSIONS.SYSTEM_USER_LIST,
    name: "导出用户",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 70,
  },
  {
    code: PERMISSIONS.SYSTEM_USER_IMPORT,
    parentCode: PERMISSIONS.SYSTEM_USER_LIST,
    name: "导入用户",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 80,
  },
  {
    code: PERMISSIONS.SYSTEM_DICT_LIST,
    parentCode: PERMISSIONS.SYSTEM,
    name: "数据字典",
    type: PERMISSION_TYPES.MENU,
    routeKey: "/system/dictionaries",
    icon: "book-open",
    sortOrder: 40,
  },
  {
    code: PERMISSIONS.SYSTEM_DICT_CREATE,
    parentCode: PERMISSIONS.SYSTEM_DICT_LIST,
    name: "新增字典",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 10,
  },
  {
    code: PERMISSIONS.SYSTEM_DICT_UPDATE,
    parentCode: PERMISSIONS.SYSTEM_DICT_LIST,
    name: "编辑字典",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 20,
  },
  {
    code: PERMISSIONS.SYSTEM_DICT_DELETE,
    parentCode: PERMISSIONS.SYSTEM_DICT_LIST,
    name: "删除字典",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 30,
  },
  {
    code: PERMISSIONS.SYSTEM_DICT_REFRESH,
    parentCode: PERMISSIONS.SYSTEM_DICT_LIST,
    name: "刷新字典缓存",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 40,
  },
  {
    code: PERMISSIONS.SYSTEM_CONFIG_LIST,
    parentCode: PERMISSIONS.SYSTEM,
    name: "系统参数",
    type: PERMISSION_TYPES.MENU,
    routeKey: "/system/configs",
    icon: "sliders",
    sortOrder: 50,
  },
  {
    code: PERMISSIONS.SYSTEM_CONFIG_CREATE,
    parentCode: PERMISSIONS.SYSTEM_CONFIG_LIST,
    name: "新增参数",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 10,
  },
  {
    code: PERMISSIONS.SYSTEM_CONFIG_UPDATE,
    parentCode: PERMISSIONS.SYSTEM_CONFIG_LIST,
    name: "编辑参数",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 20,
  },
  {
    code: PERMISSIONS.SYSTEM_CONFIG_DELETE,
    parentCode: PERMISSIONS.SYSTEM_CONFIG_LIST,
    name: "删除参数",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 30,
  },
  {
    code: PERMISSIONS.SYSTEM_SETTING_READ,
    parentCode: PERMISSIONS.SYSTEM,
    name: "系统设置",
    type: PERMISSION_TYPES.MENU,
    routeKey: "/system/settings",
    icon: "settings",
    sortOrder: 55,
  },
  {
    code: PERMISSIONS.SYSTEM_SETTING_UPDATE,
    parentCode: PERMISSIONS.SYSTEM_SETTING_READ,
    name: "修改系统设置",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 10,
  },
  {
    code: PERMISSIONS.SYSTEM_NOTICE_LIST,
    parentCode: PERMISSIONS.SYSTEM,
    name: "通知公告",
    type: PERMISSION_TYPES.MENU,
    routeKey: "/system/notices",
    icon: "megaphone",
    sortOrder: 60,
  },
  {
    code: PERMISSIONS.SYSTEM_NOTICE_CREATE,
    parentCode: PERMISSIONS.SYSTEM_NOTICE_LIST,
    name: "新增公告",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 10,
  },
  {
    code: PERMISSIONS.SYSTEM_NOTICE_UPDATE,
    parentCode: PERMISSIONS.SYSTEM_NOTICE_LIST,
    name: "编辑公告",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 20,
  },
  {
    code: PERMISSIONS.SYSTEM_NOTICE_DELETE,
    parentCode: PERMISSIONS.SYSTEM_NOTICE_LIST,
    name: "删除公告",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 30,
  },
  {
    code: PERMISSIONS.SYSTEM_NOTICE_PUBLISH,
    parentCode: PERMISSIONS.SYSTEM_NOTICE_LIST,
    name: "发布与撤回公告",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 40,
  },
  {
    code: PERMISSIONS.SYSTEM_FILE_LIST,
    parentCode: PERMISSIONS.SYSTEM,
    name: "文件管理",
    type: PERMISSION_TYPES.MENU,
    routeKey: "/system/files",
    icon: "folder",
    sortOrder: 65,
  },
  {
    code: PERMISSIONS.SYSTEM_FILE_UPLOAD,
    parentCode: PERMISSIONS.SYSTEM,
    name: "上传受控文件",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 70,
  },
  {
    code: PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
    parentCode: PERMISSIONS.SYSTEM,
    name: "下载受控文件",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 80,
  },
  {
    code: PERMISSIONS.EXAMPLE_ATTACHMENT_READ,
    parentCode: PERMISSIONS.SYSTEM,
    name: "查看附件示例记录",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 90,
  },
  {
    code: PERMISSIONS.EXAMPLE_ATTACHMENT_CREATE,
    parentCode: PERMISSIONS.SYSTEM,
    name: "新建附件示例记录",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 100,
  },
  {
    code: PERMISSIONS.LOG,
    parentCode: null,
    name: "日志管理",
    type: PERMISSION_TYPES.DIR,
    routeKey: "/logs",
    icon: "file-text",
    sortOrder: 20,
  },
  {
    code: PERMISSIONS.LOG_AUDIT_LIST,
    parentCode: PERMISSIONS.LOG,
    name: "操作日志",
    type: PERMISSION_TYPES.MENU,
    routeKey: "/logs/audit",
    icon: "history",
    sortOrder: 10,
  },
  {
    code: PERMISSIONS.LOG_LOGIN_LIST,
    parentCode: PERMISSIONS.LOG,
    name: "登录日志",
    type: PERMISSION_TYPES.MENU,
    routeKey: "/logs/login",
    icon: "log-in",
    sortOrder: 20,
  },
  {
    code: PERMISSIONS.MONITOR,
    parentCode: null,
    name: "系统监控",
    type: PERMISSION_TYPES.DIR,
    routeKey: "/monitor",
    icon: "activity",
    sortOrder: 30,
  },
  {
    code: PERMISSIONS.MONITOR_ONLINE_LIST,
    parentCode: PERMISSIONS.MONITOR,
    name: "在线用户",
    type: PERMISSION_TYPES.MENU,
    routeKey: "/monitor/online",
    icon: "radio",
    sortOrder: 10,
  },
  {
    code: PERMISSIONS.MONITOR_ONLINE_REVOKE,
    parentCode: PERMISSIONS.MONITOR_ONLINE_LIST,
    name: "强退会话",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 10,
  },
  {
    code: PERMISSIONS.MONITOR_CACHE_LIST,
    parentCode: PERMISSIONS.MONITOR,
    name: "缓存监控",
    type: PERMISSION_TYPES.MENU,
    routeKey: "/monitor/cache",
    icon: "database",
    sortOrder: 20,
  },
  {
    code: PERMISSIONS.MONITOR_CACHE_DELETE,
    parentCode: PERMISSIONS.MONITOR_CACHE_LIST,
    name: "清理缓存",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 10,
  },
  {
    code: PERMISSIONS.MONITOR_SERVER_VIEW,
    parentCode: PERMISSIONS.MONITOR,
    name: "服务监控",
    type: PERMISSION_TYPES.MENU,
    routeKey: "/monitor/server",
    icon: "server",
    sortOrder: 30,
  },
  {
    code: PERMISSIONS.MONITOR_JOB_LIST,
    parentCode: PERMISSIONS.MONITOR,
    name: "定时任务",
    type: PERMISSION_TYPES.MENU,
    routeKey: "/monitor/jobs",
    icon: "clock",
    sortOrder: 40,
  },
  {
    code: PERMISSIONS.MONITOR_JOB_CREATE,
    parentCode: PERMISSIONS.MONITOR_JOB_LIST,
    name: "新增定时任务",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 10,
  },
  {
    code: PERMISSIONS.MONITOR_JOB_UPDATE,
    parentCode: PERMISSIONS.MONITOR_JOB_LIST,
    name: "编辑与启停定时任务",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 20,
  },
  {
    code: PERMISSIONS.MONITOR_JOB_DELETE,
    parentCode: PERMISSIONS.MONITOR_JOB_LIST,
    name: "删除定时任务",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 30,
  },
  {
    code: PERMISSIONS.MONITOR_JOB_RUN,
    parentCode: PERMISSIONS.MONITOR_JOB_LIST,
    name: "立即执行定时任务",
    type: PERMISSION_TYPES.ACTION,
    routeKey: null,
    icon: null,
    sortOrder: 40,
  },
  {
    code: PERMISSIONS.MONITOR_JOB_LOG_LIST,
    parentCode: PERMISSIONS.MONITOR,
    name: "任务日志",
    type: PERMISSION_TYPES.MENU,
    routeKey: "/monitor/job-logs",
    icon: "list-checks",
    sortOrder: 50,
  },
] as const;

export interface AuditActionModuleOption {
  readonly label: string;
  readonly value: string;
}

/**
 * Code-owned Audit Log module filter catalog shared between API audit action prefixes and the
 * Admin Audit Log filter UI, aligned with `PERMISSION_CATALOG` labels.
 */
export const AUDIT_ACTION_MODULES: readonly AuditActionModuleOption[] = [
  { label: "用户管理", value: "system:user:" },
  { label: "角色管理", value: "system:role:" },
  { label: "部门管理", value: "system:dept:" },
  { label: "数据字典", value: "system:dict:" },
  { label: "系统参数", value: "system:config:" },
  { label: "系统设置", value: "system:setting:" },
  { label: "通知公告", value: "system:notice:" },
  { label: "文件存储", value: "system:file:" },
  { label: "附件示例", value: "example:attachment:" },
  { label: "数据导出", value: "system:export:" },
  { label: "会话切换", value: "system:session:" },
  { label: "在线用户", value: "monitor:online:" },
  { label: "缓存监控", value: "monitor:cache:" },
  { label: "定时任务", value: "monitor:job:" },
  { label: "队列看板", value: "monitor:queue:" },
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
