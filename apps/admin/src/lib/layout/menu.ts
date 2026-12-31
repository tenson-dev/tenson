import {
  Activity01Icon,
  AiBrain01Icon,
  AiChipIcon,
  AiSettingIcon,
  AiSparklesIcon,
  ApiGatewayIcon,
  Audit01Icon,
  BookBookmark01Icon,
  BotIcon,
  ComponentIcon,
  DashboardSquare01Icon,
  DatabaseLightningIcon,
  File02Icon,
  FileClockIcon,
  Folder01Icon,
  FolderLibraryIcon,
  GaugeIcon,
  Layers01Icon,
  Login02Icon,
  Megaphone01Icon,
  Notification02Icon,
  PlugSocketIcon,
  Pulse01Icon,
  PuzzleIcon,
  ServerStack01Icon,
  Settings01Icon,
  Settings02Icon,
  ShieldUserIcon,
  SlidersHorizontalIcon,
  StethoscopeIcon,
  Structure01Icon,
  TimeScheduleIcon,
  UserGroupIcon,
  UserStatusIcon,
  WorkflowSquare03Icon,
} from "@hugeicons/core-free-icons";
import type { IconSvgElement } from "@hugeicons/react";
import type { StaticDataRouteOption } from "@tanstack/react-router";
import {
  hasPermissions,
  PERMISSION_CATALOG,
  PERMISSION_TYPES,
  PERMISSIONS,
  type PermissionCheckMode,
  type PermissionCode,
} from "@tenson/shared";

import type { PageTitleKey } from "../../i18n/document-title";
import type { AdminMessages } from "../../i18n/messages";
import type { FileRouteTypes } from "../../routeTree.gen";
import { isDemoModulesEnabled } from "../runtime/demo-modules";

export type AdminRoutePath = FileRouteTypes["to"];
export type AdminMenuIcon = IconSvgElement;

export interface AdminMenuItem {
  id: string;
  label: string;
  to?: AdminRoutePath;
  pathPrefix?: string;
  icon?: AdminMenuIcon;
  section?: string;
  sidebarHidden?: boolean;
  keywords?: readonly string[];
  requiredPermission?: PermissionCode | readonly PermissionCode[];
  permissionMode?: PermissionCheckMode;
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

export interface AdminBreadcrumbItem {
  id: string;
  label: string;
  to?: string;
}

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    breadcrumb?: PageTitleKey;
  }
}

/**
 * Compile-time checked route-to-Cmd+K keyword registry for static leaf menus derived from
 * `PERMISSION_CATALOG` (ADR-0005). Every key is constrained to `AdminRoutePath` so renamed or
 * removed TanStack Router files fail `tsc` immediately.
 */
export const MENU_LEAF_KEYWORDS = {
  "/system/departments": "kwDepartments",
  "/system/roles": "kwRoles",
  "/system/access-diagnostics": "kwAccessDiagnosis",
  "/system/users": "kwUsers",
  "/system/dictionaries": "kwDictionaries",
  "/system/configs": "kwConfigs",
  "/system/settings": "kwSettings",
  "/system/notices": "kwNotices",
  "/system/files": "kwFiles",
  "/system/webhooks": "kwWebhooks",
  "/agent/chat": "kwAgentChat",
  "/agent/models": "kwAgentModels",
  "/agent/knowledge": "kwAgentKnowledge",
  "/agent/definitions": "kwAgentDefinitions",
  "/agent/skills": "kwAgentSkills",
  "/agent/mcp": "kwAgentMcp",
  "/agent/automations": "kwAgentAutomations",
  "/agent/runs": "kwAgentRuns",
  "/agent/metering": "kwMetering",
  "/agent/settings": "kwAgentSettings",
  "/logs/audit": "kwAudit",
  "/logs/login": "kwLogin",
  "/monitor/online": "kwOnline",
  "/monitor/cache": "kwCache",
  "/monitor/server": "kwServer",
  "/monitor/jobs": "kwJobs",
  "/monitor/job-logs": "kwJobLogs",
  "/monitor/queues": "kwQueues",
  "/monitor/notifications": "kwNotificationDeliveries",
  "/monitor/diagnostics": "kwDiagnostics",
} as const satisfies Partial<Record<AdminRoutePath, keyof AdminMessages["shell"]>>;

type MenuLeafRoutePath = keyof typeof MENU_LEAF_KEYWORDS;

export const MENU_DIR_ICONS: Readonly<Record<string, AdminMenuIcon>> = {
  "/agent": AiBrain01Icon,
  "/system": Settings02Icon,
  "/monitor": Pulse01Icon,
  "/logs": File02Icon,
};

export const MENU_LEAF_ICONS = {
  "/system/departments": Structure01Icon,
  "/system/roles": ShieldUserIcon,
  "/system/access-diagnostics": Audit01Icon,
  "/system/users": UserGroupIcon,
  "/system/dictionaries": BookBookmark01Icon,
  "/system/configs": SlidersHorizontalIcon,
  "/system/settings": Settings01Icon,
  "/system/notices": Megaphone01Icon,
  "/system/files": Folder01Icon,
  "/system/webhooks": ApiGatewayIcon,
  "/agent/chat": AiSparklesIcon,
  "/agent/models": AiChipIcon,
  "/agent/knowledge": FolderLibraryIcon,
  "/agent/definitions": BotIcon,
  "/agent/skills": PuzzleIcon,
  "/agent/mcp": PlugSocketIcon,
  "/agent/automations": WorkflowSquare03Icon,
  "/agent/runs": Activity01Icon,
  "/agent/metering": GaugeIcon,
  "/agent/settings": AiSettingIcon,
  "/logs/audit": Audit01Icon,
  "/logs/login": Login02Icon,
  "/monitor/online": UserStatusIcon,
  "/monitor/cache": DatabaseLightningIcon,
  "/monitor/server": ServerStack01Icon,
  "/monitor/jobs": TimeScheduleIcon,
  "/monitor/job-logs": FileClockIcon,
  "/monitor/queues": Layers01Icon,
  "/monitor/notifications": Notification02Icon,
  "/monitor/diagnostics": StethoscopeIcon,
} as const satisfies Record<MenuLeafRoutePath, AdminMenuIcon>;

/**
 * Optional visual section keys for leaf menus within a parent directory.
 * Adjacent visible leaves with different section keys are separated by a subtle
 * divider in the expanded sidebar without altering permissions, breadcrumbs, or Cmd+K.
 */
export const MENU_LEAF_SECTIONS = {
  "/agent/chat": "use",
  "/agent/automations": "use",
  "/agent/definitions": "build",
  "/agent/knowledge": "build",
  "/agent/skills": "build",
  "/agent/mcp": "build",
  "/agent/runs": "operate",
  "/agent/metering": "operate",
  "/agent/models": "configure",
  "/agent/settings": "configure",
  "/system/users": "identity",
  "/system/roles": "identity",
  "/system/access-diagnostics": "identity",
  "/system/departments": "identity",
  "/system/notices": "resources",
  "/system/files": "resources",
  "/system/webhooks": "resources",
  "/system/dictionaries": "configure",
  "/system/configs": "configure",
  "/system/settings": "configure",
  "/monitor/online": "runtime",
  "/monitor/server": "runtime",
  "/monitor/cache": "runtime",
  "/monitor/jobs": "jobs",
  "/monitor/job-logs": "jobs",
  "/monitor/queues": "jobs",
  "/monitor/notifications": "jobs",
  "/monitor/diagnostics": "runtime",
} as const satisfies Partial<Record<MenuLeafRoutePath, string>>;

/**
 * Secondary or merged routes hidden from the primary sidebar while remaining accessible
 * via page tabs, parent entry points, breadcrumbs, and Cmd+K search.
 */
export const SIDEBAR_HIDDEN_MENU_PATHS: ReadonlySet<MenuLeafRoutePath> = new Set([
  "/monitor/job-logs",
  "/system/configs",
  "/system/access-diagnostics",
]);

/**
 * Routes that host merged tabs from multiple permissions so users holding any hosted
 * tab's permission still see the combined sidebar entry.
 */
const MENU_LEAF_ANY_PERMISSIONS: Readonly<
  Partial<Record<MenuLeafRoutePath, readonly PermissionCode[]>>
> = {
  "/monitor/jobs": [PERMISSIONS.MONITOR_JOB_LIST, PERMISSIONS.MONITOR_JOB_LOG_LIST],
  "/system/settings": [PERMISSIONS.SYSTEM_SETTING_READ, PERMISSIONS.SYSTEM_CONFIG_LIST],
};

export function isMenuLeafRoutePath(routeKey: string | null): routeKey is MenuLeafRoutePath {
  return routeKey !== null && Object.hasOwn(MENU_LEAF_KEYWORDS, routeKey);
}

function routeKeyToMenuId(routeKey: string): string {
  return routeKey.replace(/^\//, "").replaceAll("/", "-");
}

export function buildAdminMenuTree(
  messages: Pick<AdminMessages, "permissions" | "shell">,
  options?: { readonly includeDemoModules?: boolean },
): readonly AdminMenuItem[] {
  const includeDemoModules = options?.includeDemoModules ?? isDemoModulesEnabled();
  const dirs = PERMISSION_CATALOG.filter((entry) => entry.type === PERMISSION_TYPES.DIR).toSorted(
    (a, b) => a.sortOrder - b.sortOrder,
  );
  const menusByParent = Map.groupBy(
    PERMISSION_CATALOG.filter((entry) => entry.type === PERMISSION_TYPES.MENU && entry.parentCode),
    (entry) => entry.parentCode!,
  );

  const derivedGroups: AdminMenuItem[] = dirs.map((dir) => {
    const children = (menusByParent.get(dir.code) ?? [])
      .toSorted((a, b) => a.sortOrder - b.sortOrder)
      .map((menu): AdminMenuItem => {
        if (!isMenuLeafRoutePath(menu.routeKey)) {
          throw new Error(
            `PERMISSION_CATALOG menu "${menu.code}" has unregistered routeKey "${String(menu.routeKey)}" in MENU_LEAF_KEYWORDS`,
          );
        }
        const section = Object.hasOwn(MENU_LEAF_SECTIONS, menu.routeKey)
          ? MENU_LEAF_SECTIONS[menu.routeKey as keyof typeof MENU_LEAF_SECTIONS]
          : undefined;
        const anyPermissions = MENU_LEAF_ANY_PERMISSIONS[menu.routeKey];
        const sidebarHidden = SIDEBAR_HIDDEN_MENU_PATHS.has(menu.routeKey);
        return {
          id: routeKeyToMenuId(menu.routeKey),
          label: messages.permissions[menu.code],
          to: menu.routeKey,
          icon: MENU_LEAF_ICONS[menu.routeKey],
          ...(section ? { section } : {}),
          ...(sidebarHidden ? { sidebarHidden: true } : {}),
          requiredPermission: anyPermissions ?? menu.code,
          ...(anyPermissions ? { permissionMode: "ANY" as const } : {}),
          keywords: messages.shell[MENU_LEAF_KEYWORDS[menu.routeKey]].split(", "),
        };
      });

    const dirIcon =
      dir.routeKey && Object.hasOwn(MENU_DIR_ICONS, dir.routeKey)
        ? MENU_DIR_ICONS[dir.routeKey]
        : Layers01Icon;

    return {
      id: dir.routeKey ? routeKeyToMenuId(dir.routeKey) : dir.code,
      label: messages.permissions[dir.code],
      icon: dirIcon,
      pathPrefix: dir.routeKey ?? undefined,
      children,
    };
  });

  const demoItems: AdminMenuItem[] = includeDemoModules
    ? [
        {
          id: "components",
          label: messages.shell.components,
          to: "/components",
          icon: ComponentIcon,
          keywords: messages.shell.kwComponents.split(", "),
        },
      ]
    : [];

  return [
    {
      id: "dashboard",
      label: messages.shell.dashboard,
      to: "/",
      icon: DashboardSquare01Icon,
      keywords: messages.shell.kwDashboard.split(", "),
    },
    ...demoItems,
    ...derivedGroups,
  ];
}

export function filterMenuTree(
  items: readonly AdminMenuItem[],
  authz: { permissions: readonly string[]; isSuperAdmin: boolean } | null | undefined,
  options?: { readonly includeHidden?: boolean },
): AdminMenuItem[] {
  if (!authz) return [];
  const includeHidden = options?.includeHidden ?? false;

  const filtered: AdminMenuItem[] = [];
  for (const item of items) {
    if (!includeHidden && item.sidebarHidden) {
      continue;
    }

    if (
      item.requiredPermission &&
      !hasPermissions(
        authz.permissions,
        authz.isSuperAdmin,
        item.requiredPermission,
        item.permissionMode ?? "ALL",
      )
    ) {
      continue;
    }

    if (item.children) {
      const visibleChildren = filterMenuTree(item.children, authz, options);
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
  rootGroup: string,
): FlattenedMenuItem[] {
  const visibleTree = filterMenuTree(items, authz, { includeHidden: true });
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

  walk(visibleTree, rootGroup);
  return flat;
}

export function collectMenuSearchTerms(items: readonly FlattenedMenuItem[]) {
  const aliases = new Map<string, Set<string>>();
  for (const { id, label, group, keywords } of items) {
    const terms = aliases.get(id) ?? new Set<string>();
    for (const term of [label, group, ...keywords]) {
      terms.add(term);
    }
    aliases.set(id, terms);
  }
  return aliases;
}

function normalizePathname(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.slice(0, -1);
  }
  return pathname || "/";
}

function findMenuTrail(
  items: readonly AdminMenuItem[],
  targetPath: string,
): AdminMenuItem[] | null {
  for (const item of items) {
    if (item.to === targetPath || item.pathPrefix === targetPath) {
      return [item];
    }
    if (item.children && item.children.length > 0) {
      const childTrail = findMenuTrail(item.children, targetPath);
      if (childTrail) {
        return [item, ...childTrail];
      }
    }
  }
  return null;
}

export function resolveAdminBreadcrumbs(
  pathname: string,
  menuTree: readonly AdminMenuItem[],
  matches: readonly { pathname: string; staticData: StaticDataRouteOption }[],
  translate: (key: PageTitleKey) => string,
): AdminBreadcrumbItem[] {
  const normalized = normalizePathname(pathname);
  const rootItem = menuTree.find((item) => item.to === "/");
  const dashboardLabel = rootItem?.label ?? translate("shell.dashboard");

  if (normalized === "/") {
    return [{ id: "dashboard", label: dashboardLabel }];
  }

  // File routes can be flat even when their URLs descend from a menu page.
  let ancestor = normalized;
  let trail = findMenuTrail(menuTree, ancestor);
  while (!trail && ancestor !== "/") {
    ancestor = ancestor.slice(0, ancestor.lastIndexOf("/")) || "/";
    if (ancestor !== "/") trail = findMenuTrail(menuTree, ancestor);
  }

  const breadcrumbs: AdminBreadcrumbItem[] = [{ id: "dashboard", label: dashboardLabel, to: "/" }];
  for (const item of trail ?? []) {
    breadcrumbs.push({
      id: item.id,
      label: item.label,
      ...(item.to && item.to !== normalized ? { to: item.to } : {}),
    });
  }

  const routePaths = new Map<string, PageTitleKey>();
  for (const { pathname: matchedPath, staticData } of matches) {
    const path = normalizePathname(matchedPath);
    if (
      staticData.breadcrumb &&
      path.startsWith(ancestor === "/" ? "/" : `${ancestor}/`) &&
      path !== ancestor
    )
      routePaths.set(path, staticData.breadcrumb);
  }

  for (const [path, label] of routePaths) {
    breadcrumbs.push({
      id: path,
      label: translate(label),
      ...(path === normalized ? {} : { to: path }),
    });
  }
  if (ancestor !== normalized && !routePaths.has(normalized)) {
    breadcrumbs.push({ id: normalized, label: normalized.slice(normalized.lastIndexOf("/") + 1) });
  }
  return breadcrumbs;
}
