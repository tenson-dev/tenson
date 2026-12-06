import { hasPermissions, type PermissionCode, PERMISSIONS } from "@workspace/shared";

import type { FileRouteTypes } from "../routeTree.gen";

export type AdminRoutePath = FileRouteTypes["to"];

export interface AdminMenuItem {
  id: string;
  label: string;
  to?: AdminRoutePath;
  keywords?: readonly string[];
  requiredPermission?: PermissionCode | readonly PermissionCode[];
  children?: readonly AdminMenuItem[];
}

export interface FlattenedMenuItem {
  id: string;
  label: string;
  group: string;
  to: AdminRoutePath;
  keywords: readonly string[];
}

/**
 * Static sidebar menu tree aligned with code-owned Permissions (ADR-0005).
 */
export const ADMIN_MENU_TREE: readonly AdminMenuItem[] = [
  {
    id: "dashboard",
    label: "工作台",
    to: "/",
    keywords: ["首页", "概览", "健康", "dashboard", "home"],
  },
  {
    id: "system",
    label: "系统管理",
    children: [
      {
        id: "system-departments",
        label: "部门管理",
        to: "/system/departments",
        requiredPermission: PERMISSIONS.SYSTEM_DEPT_LIST,
        keywords: ["组织", "架构", "部门树", "department", "org"],
      },
      {
        id: "system-roles",
        label: "角色管理",
        to: "/system/roles",
        requiredPermission: PERMISSIONS.SYSTEM_ROLE_LIST,
        keywords: ["权限", "角色", "数据范围", "role", "rbac"],
      },
      {
        id: "system-users",
        label: "用户管理",
        to: "/system/users",
        requiredPermission: PERMISSIONS.SYSTEM_USER_LIST,
        keywords: ["人员", "用户", "封禁", "重置密码", "user"],
      },
      {
        id: "system-dictionaries",
        label: "数据字典",
        to: "/system/dictionaries",
        requiredPermission: PERMISSIONS.SYSTEM_DICT_LIST,
        keywords: ["字典", "枚举", "标签", "dictionary", "dict"],
      },
      {
        id: "system-configs",
        label: "系统参数",
        to: "/system/configs",
        requiredPermission: PERMISSIONS.SYSTEM_CONFIG_LIST,
        keywords: ["参数", "配置", "全局设置", "config", "setting"],
      },
      {
        id: "system-notices",
        label: "通知公告",
        to: "/system/notices",
        requiredPermission: PERMISSIONS.SYSTEM_NOTICE_LIST,
        keywords: ["公告", "通知", "富文本", "notice", "announcement"],
      },
    ],
  },
  {
    id: "logs",
    label: "日志管理",
    children: [
      {
        id: "logs-audit",
        label: "操作日志",
        to: "/logs/audit",
        requiredPermission: PERMISSIONS.LOG_AUDIT_LIST,
        keywords: ["审计", "操作日志", "变更", "diff", "audit", "log"],
      },
      {
        id: "logs-login",
        label: "登录日志",
        to: "/logs/login",
        requiredPermission: PERMISSIONS.LOG_LOGIN_LIST,
        keywords: ["登录", "认证日志", "login", "log"],
      },
    ],
  },
  {
    id: "monitor",
    label: "系统监控",
    children: [
      {
        id: "monitor-online",
        label: "在线用户",
        to: "/monitor/online",
        requiredPermission: PERMISSIONS.MONITOR_ONLINE_LIST,
        keywords: ["在线", "会话", "强退", "session", "online", "monitor"],
      },
      {
        id: "monitor-cache",
        label: "缓存监控",
        to: "/monitor/cache",
        requiredPermission: PERMISSIONS.MONITOR_CACHE_LIST,
        keywords: ["缓存", "redis", "scan", "ttl", "cache", "monitor"],
      },
      {
        id: "monitor-server",
        label: "服务监控",
        to: "/monitor/server",
        requiredPermission: PERMISSIONS.MONITOR_SERVER_VIEW,
        keywords: ["服务", "宿主机", "cpu", "内存", "磁盘", "echarts", "server", "monitor"],
      },
      {
        id: "monitor-jobs",
        label: "定时任务",
        to: "/monitor/jobs",
        requiredPermission: PERMISSIONS.MONITOR_JOB_LIST,
        keywords: ["定时任务", "调度", "作业", "bullmq", "cron", "job", "monitor"],
      },
      {
        id: "monitor-job-logs",
        label: "任务日志",
        to: "/monitor/job-logs",
        requiredPermission: PERMISSIONS.MONITOR_JOB_LOG_LIST,
        keywords: ["任务日志", "执行日志", "堆栈", "定时任务", "job", "log", "monitor"],
      },
    ],
  },
] as const;

export function filterMenuTree(
  items: readonly AdminMenuItem[],
  authz: { permissions: readonly string[]; isSuperAdmin: boolean } | null | undefined,
): AdminMenuItem[] {
  if (!authz) return [];

  const filtered: AdminMenuItem[] = [];
  for (const item of items) {
    if (
      item.requiredPermission &&
      !hasPermissions(authz.permissions, authz.isSuperAdmin, item.requiredPermission, "ALL")
    ) {
      continue;
    }

    if (item.children) {
      const visibleChildren = filterMenuTree(item.children, authz);
      if (visibleChildren.length === 0) {
        continue;
      }
      filtered.push({ ...item, children: visibleChildren });
      continue;
    }

    filtered.push(item);
  }
  return filtered;
}

export function flattenAuthorizedMenus(
  items: readonly AdminMenuItem[],
  authz: { permissions: readonly string[]; isSuperAdmin: boolean } | null | undefined,
): FlattenedMenuItem[] {
  const visibleTree = filterMenuTree(items, authz);
  const flat: FlattenedMenuItem[] = [];

  const walk = (nodes: readonly AdminMenuItem[], group: string) => {
    for (const node of nodes) {
      if (node.children && node.children.length > 0) {
        walk(node.children, node.label);
      } else if (node.to) {
        flat.push({
          id: node.id,
          label: node.label,
          group,
          to: node.to,
          keywords: node.keywords ?? [],
        });
      }
    }
  };

  walk(visibleTree, "快捷导航");
  return flat;
}
