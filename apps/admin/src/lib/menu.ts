import {
  Audit01Icon,
  BookBookmark01Icon,
  ComponentIcon,
  DashboardSquare01Icon,
  DatabaseLightningIcon,
  FileClockIcon,
  Login02Icon,
  Megaphone01Icon,
  ServerStack01Icon,
  ShieldUserIcon,
  SlidersHorizontalIcon,
  Structure01Icon,
  TimeScheduleIcon,
  UserGroupIcon,
  UserStatusIcon,
} from "@hugeicons/core-free-icons";
import type { IconSvgElement } from "@hugeicons/react";
import {
  hasPermissions,
  PERMISSION_CATALOG,
  PERMISSION_TYPES,
  type PermissionCode,
} from "@workspace/shared";

import type { FileRouteTypes } from "../routeTree.gen";

export type AdminRoutePath = FileRouteTypes["to"];
export type AdminMenuIcon = IconSvgElement;

export interface AdminMenuItem {
  id: string;
  label: string;
  to?: AdminRoutePath;
  icon?: AdminMenuIcon;
  keywords?: readonly string[];
  requiredPermission?: PermissionCode | readonly PermissionCode[];
  children?: readonly AdminMenuItem[];
}

export interface FlattenedMenuItem {
  id: string;
  label: string;
  group: string;
  to: AdminRoutePath;
  icon?: AdminMenuIcon;
  keywords: readonly string[];
}

/**
 * Compile-time checked route-to-Cmd+K keyword registry for static leaf menus derived from
 * `PERMISSION_CATALOG` (ADR-0005). Every key is constrained to `AdminRoutePath` so renamed or
 * removed TanStack Router files fail `tsc` immediately.
 */
export const MENU_LEAF_KEYWORDS = {
  "/system/departments": ["组织", "架构", "部门树", "department", "org"],
  "/system/roles": ["权限", "角色", "数据范围", "role", "rbac"],
  "/system/users": ["人员", "用户", "封禁", "重置密码", "user"],
  "/system/dictionaries": ["字典", "枚举", "标签", "dictionary", "dict"],
  "/system/configs": ["参数", "配置", "全局设置", "config", "setting"],
  "/system/notices": ["公告", "通知", "富文本", "notice", "announcement"],
  "/logs/audit": ["审计", "操作日志", "变更", "diff", "audit", "log"],
  "/logs/login": ["登录", "认证日志", "login", "log"],
  "/monitor/online": ["在线", "会话", "强退", "session", "online", "monitor"],
  "/monitor/cache": ["缓存", "redis", "scan", "ttl", "cache", "monitor"],
  "/monitor/server": ["服务", "宿主机", "cpu", "内存", "磁盘", "echarts", "server", "monitor"],
  "/monitor/jobs": ["定时任务", "调度", "作业", "bullmq", "cron", "job", "monitor"],
  "/monitor/job-logs": ["任务日志", "执行日志", "堆栈", "定时任务", "job", "log", "monitor"],
} as const satisfies Partial<Record<AdminRoutePath, readonly string[]>>;

type MenuLeafRoutePath = keyof typeof MENU_LEAF_KEYWORDS;

export const MENU_LEAF_ICONS = {
  "/system/departments": Structure01Icon,
  "/system/roles": ShieldUserIcon,
  "/system/users": UserGroupIcon,
  "/system/dictionaries": BookBookmark01Icon,
  "/system/configs": SlidersHorizontalIcon,
  "/system/notices": Megaphone01Icon,
  "/logs/audit": Audit01Icon,
  "/logs/login": Login02Icon,
  "/monitor/online": UserStatusIcon,
  "/monitor/cache": DatabaseLightningIcon,
  "/monitor/server": ServerStack01Icon,
  "/monitor/jobs": TimeScheduleIcon,
  "/monitor/job-logs": FileClockIcon,
} as const satisfies Record<MenuLeafRoutePath, AdminMenuIcon>;

function isMenuLeafRoutePath(routeKey: string | null): routeKey is MenuLeafRoutePath {
  return routeKey !== null && Object.hasOwn(MENU_LEAF_KEYWORDS, routeKey);
}

function routeKeyToMenuId(routeKey: string): string {
  return routeKey.replace(/^\//, "").replaceAll("/", "-");
}

function buildAdminMenuTree(): readonly AdminMenuItem[] {
  const dirs = PERMISSION_CATALOG.filter((entry) => entry.type === PERMISSION_TYPES.DIR).sort(
    (a, b) => a.sortOrder - b.sortOrder,
  );
  const menusByParent = new Map<PermissionCode, Array<(typeof PERMISSION_CATALOG)[number]>>();

  for (const entry of PERMISSION_CATALOG) {
    if (entry.type !== PERMISSION_TYPES.MENU || !entry.parentCode) {
      continue;
    }
    const list = menusByParent.get(entry.parentCode) ?? [];
    list.push(entry);
    menusByParent.set(entry.parentCode, list);
  }

  const derivedGroups: AdminMenuItem[] = dirs.map((dir) => {
    const children = [...(menusByParent.get(dir.code) ?? [])]
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((menu): AdminMenuItem => {
        if (!isMenuLeafRoutePath(menu.routeKey)) {
          throw new Error(
            `PERMISSION_CATALOG menu "${menu.code}" has unregistered routeKey "${String(menu.routeKey)}" in MENU_LEAF_KEYWORDS`,
          );
        }
        return {
          id: routeKeyToMenuId(menu.routeKey),
          label: menu.name,
          to: menu.routeKey,
          icon: MENU_LEAF_ICONS[menu.routeKey],
          requiredPermission: menu.code,
          keywords: MENU_LEAF_KEYWORDS[menu.routeKey],
        };
      });

    return {
      id: dir.routeKey ? routeKeyToMenuId(dir.routeKey) : dir.code,
      label: dir.name,
      children,
    };
  });

  return [
    {
      id: "dashboard",
      label: "工作台",
      to: "/",
      icon: DashboardSquare01Icon,
      keywords: ["首页", "概览", "健康", "dashboard", "home"],
    },
    {
      id: "components",
      label: "组件展示",
      to: "/components",
      icon: ComponentIcon,
      keywords: ["组件", "示例", "Segmented Control", "Time Input", "DateTimePicker", "File Input"],
    },
    ...derivedGroups,
  ];
}

/**
 * Static sidebar menu tree derived directly from code-owned `PERMISSION_CATALOG` (ADR-0005).
 */
export const ADMIN_MENU_TREE: readonly AdminMenuItem[] = buildAdminMenuTree();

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
          icon: node.icon,
          keywords: node.keywords ?? [],
        });
      }
    }
  };

  walk(visibleTree, "快捷导航");
  return flat;
}
