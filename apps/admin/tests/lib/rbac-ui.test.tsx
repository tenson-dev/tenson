import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  AUDIT_ACTION_MODULES,
  PERMISSION_CATALOG,
  PERMISSION_TYPES,
  PERMISSIONS,
} from "@tenson/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Can } from "@/components/auth/can";
import { createAdminTranslator, loadAdminMessages } from "@/i18n/messages";
import zh from "@/i18n/messages/zh-CN";
import {
  type AuthzMe,
  AuthzProvider,
  evaluatePermissionGuard,
  requirePermission,
} from "@/lib/auth/authz";
import {
  buildAdminMenuTree,
  collectMenuSearchTerms,
  filterMenuTree,
  flattenAuthorizedMenus,
  MENU_LEAF_ICONS,
  MENU_LEAF_KEYWORDS,
  MENU_LEAF_SECTIONS,
  resolveAdminBreadcrumbs,
} from "@/lib/layout/menu";

const adminMenu = buildAdminMenuTree(zh);

function makeAuthz(overrides: Partial<AuthzMe> = {}): AuthzMe {
  return {
    userId: "user_1",
    deptId: 1,
    deptPath: "1",
    deptName: "总公司",
    isSuperAdmin: false,
    roleCodes: [],
    permissions: [],
    dataScopes: [],
    ...overrides,
  };
}

describe("RBAC menu derivation, filtering, <Can>, and /403 route permission guard", () => {
  it("keeps queue operations out of the read-only menu's grant subtree", () => {
    const operate = PERMISSION_CATALOG.find((entry) => entry.code === "monitor:queue:operate");
    expect(operate).toMatchObject({ type: PERMISSION_TYPES.ACTION, parentCode: "monitor" });
  });

  it("derives ADMIN_MENU_TREE from PERMISSION_CATALOG with complete keyword and icon coverage", () => {
    const dirOrder = new Map(
      PERMISSION_CATALOG.filter((entry) => entry.type === PERMISSION_TYPES.DIR).map((entry) => [
        entry.code,
        entry.sortOrder,
      ]),
    );
    const catalogMenus = PERMISSION_CATALOG.filter(
      (entry) => entry.type === PERMISSION_TYPES.MENU,
    ).toSorted((a, b) => {
      const parentDiff = (dirOrder.get(a.parentCode!) ?? 0) - (dirOrder.get(b.parentCode!) ?? 0);
      return parentDiff !== 0 ? parentDiff : a.sortOrder - b.sortOrder;
    });
    const superFlattened = flattenAuthorizedMenus(
      adminMenu,
      makeAuthz({ isSuperAdmin: true }),
      zh.shell.quickNavigation,
    );

    expect(superFlattened.map(({ to }) => to)).not.toContain("/examples/projects");
    expect(superFlattened.map(({ to }) => to)).not.toContain("/components");
    expect(superFlattened[0]?.to).toBe("/");
    expect(superFlattened.slice(1).map((item) => item.to)).toEqual(
      catalogMenus.map((entry) => entry.routeKey),
    );
    expect(superFlattened.slice(1).map((item) => item.label)).toEqual(
      catalogMenus.map((entry) => zh.permissions[entry.code]),
    );

    const demoMenu = buildAdminMenuTree(zh, { includeDemoModules: true });
    const demoFlattened = flattenAuthorizedMenus(
      demoMenu,
      makeAuthz({ isSuperAdmin: true }),
      zh.shell.quickNavigation,
    );
    expect(demoFlattened[1]?.to).toBe("/components");

    for (const item of superFlattened) {
      expect(item.keywords.length).toBeGreaterThan(0);
      expect(Array.isArray(item.icon)).toBe(true);
      expect(item.icon?.length).toBeGreaterThan(0);
    }

    // Ensure no orphaned keyword or icon entries exist outside PERMISSION_CATALOG
    const catalogRouteKeys = new Set(catalogMenus.map((entry) => entry.routeKey));
    for (const routeKey of Object.keys(MENU_LEAF_KEYWORDS)) {
      expect(catalogRouteKeys.has(routeKey)).toBe(true);
    }
    for (const routeKey of Object.keys(MENU_LEAF_ICONS)) {
      expect(catalogRouteKeys.has(routeKey)).toBe(true);
    }
    for (const routeKey of Object.keys(MENU_LEAF_SECTIONS)) {
      expect(catalogRouteKeys.has(routeKey)).toBe(true);
    }
    const agentIcons = new Set(
      Object.entries(MENU_LEAF_ICONS)
        .filter(([routeKey]) => routeKey.startsWith("/agent/"))
        .map(([, icon]) => icon),
    );
    expect(agentIcons.size).toBe(
      catalogMenus.filter((entry) => entry.routeKey?.startsWith("/agent/")).length,
    );
    const nonAgentIcons = new Set(
      Object.entries(MENU_LEAF_ICONS)
        .filter(([routeKey]) => !routeKey.startsWith("/agent/"))
        .map(([, icon]) => icon),
    );
    for (const icon of agentIcons) {
      expect(nonAgentIcons.has(icon)).toBe(false);
    }
    expect(agentIcons.has(superFlattened[0]!.icon!)).toBe(false);
  });

  it("requires diagnostics view for navigation and uses the localized menu trail", async () => {
    const actions = [
      PERMISSIONS.MONITOR_DIAGNOSTICS_INSPECT,
      PERMISSIONS.MONITOR_DIAGNOSTICS_EXPORT,
    ];
    expect(
      filterMenuTree(adminMenu, makeAuthz({ permissions: actions })).map((item) => item.id),
    ).toEqual(["dashboard"]);
    for (const locale of ["zh-CN", "en-US", "ja-JP"] as const) {
      const messages = await loadAdminMessages(locale);
      const translate = createAdminTranslator({ locale, timezone: "UTC", messages });
      const tree = filterMenuTree(
        buildAdminMenuTree(messages),
        makeAuthz({ permissions: [PERMISSIONS.MONITOR_DIAGNOSTICS_VIEW] }),
      );
      const trail = resolveAdminBreadcrumbs("/monitor/diagnostics", tree, [], translate);
      expect(trail.map((item) => item.label)).toEqual([
        messages.shell.dashboard,
        messages.permissions[PERMISSIONS.MONITOR],
        messages.diagnostics.title,
      ]);
    }
  });

  it("indexes localized menu names and keywords for authorized pages", async () => {
    const authz = makeAuthz({ permissions: [PERMISSIONS.SYSTEM_USER_LIST] });
    const otherCatalogs = await Promise.all([
      loadAdminMessages("en-US"),
      loadAdminMessages("ja-JP"),
    ]);
    const commands = [zh, ...otherCatalogs].flatMap((messages) =>
      flattenAuthorizedMenus(buildAdminMenuTree(messages), authz, messages.shell.quickNavigation),
    );
    const terms = collectMenuSearchTerms(commands);
    expect([...(terms.get("system-users") ?? [])]).toEqual(
      expect.arrayContaining(["用户管理", "Users", "ユーザー管理"]),
    );
    expect(terms.get("system-users")).toContain("パスワード再設定");
    expect(terms.has("system-roles")).toBe(false);
  });

  it("resolves header breadcrumbs for workbench, nested menu leaves, account, and 403 routes", () => {
    const translate = createAdminTranslator({
      locale: "zh-CN",
      timezone: "Asia/Shanghai",
      messages: zh,
    });

    expect(resolveAdminBreadcrumbs("/", adminMenu, [], translate)).toEqual([
      { id: "dashboard", label: zh.shell.dashboard },
    ]);

    expect(resolveAdminBreadcrumbs("/system/users/", adminMenu, [], translate)).toEqual([
      { id: "dashboard", label: zh.shell.dashboard, to: "/" },
      { id: "system", label: zh.permissions["system"] },
      { id: "system-users", label: zh.permissions["system:user:list"] },
    ]);

    const demoMenu = buildAdminMenuTree(zh, { includeDemoModules: true });
    expect(resolveAdminBreadcrumbs("/components", demoMenu, [], translate)).toEqual([
      { id: "dashboard", label: zh.shell.dashboard, to: "/" },
      { id: "components", label: zh.shell.components },
    ]);

    expect(
      resolveAdminBreadcrumbs(
        "/account",
        adminMenu,
        [{ pathname: "/account", staticData: { breadcrumb: "shell.account" } }],
        translate,
      ),
    ).toEqual([
      { id: "dashboard", label: zh.shell.dashboard, to: "/" },
      { id: "/account", label: zh.shell.account },
    ]);

    expect(
      resolveAdminBreadcrumbs(
        "/403",
        adminMenu,
        [{ pathname: "/403", staticData: { breadcrumb: "shell.forbiddenTitle" } }],
        translate,
      ),
    ).toEqual([
      { id: "dashboard", label: zh.shell.dashboard, to: "/" },
      { id: "/403", label: zh.shell.forbiddenTitle },
    ]);

    expect(
      resolveAdminBreadcrumbs(
        "/system/users/u-1/devices",
        adminMenu,
        [
          { pathname: "/system/users/u-1", staticData: { breadcrumb: "account.profile" } },
          { pathname: "/system/users/u-1/devices", staticData: { breadcrumb: "account.devices" } },
        ],
        translate,
      ),
    ).toEqual([
      { id: "dashboard", label: zh.shell.dashboard, to: "/" },
      { id: "system", label: zh.permissions["system"] },
      { id: "system-users", label: zh.permissions["system:user:list"], to: "/system/users" },
      { id: "/system/users/u-1", label: zh.account.profile, to: "/system/users/u-1" },
      { id: "/system/users/u-1/devices", label: zh.account.devices },
    ]);
  });

  it("recursively filters sidebar menus and prunes empty parent directories", () => {
    // 1. User with no permissions sees only Dashboard; demo items and empty directories are omitted
    const noPermTree = filterMenuTree(adminMenu, makeAuthz());
    expect(noPermTree.map((item) => item.id)).toEqual(["dashboard"]);

    // 2. Single-permission user sees Dashboard and only the parent directory containing that leaf
    const userOnlyTree = filterMenuTree(
      adminMenu,
      makeAuthz({ permissions: [PERMISSIONS.SYSTEM_USER_LIST] }),
    );
    expect(userOnlyTree.map((item) => item.id)).toEqual(["dashboard", "system"]);
    expect(userOnlyTree[1]?.children?.map((child) => child.id)).toEqual(["system-users"]);

    const jobLogOnlyTree = filterMenuTree(
      adminMenu,
      makeAuthz({ permissions: [PERMISSIONS.MONITOR_JOB_LOG_LIST] }),
    );
    expect(jobLogOnlyTree.map((item) => item.id)).toEqual(["dashboard", "monitor"]);
    expect(jobLogOnlyTree[1]?.children?.map((child) => child.id)).toEqual(["monitor-job-logs"]);
  });

  it("only lists file management under System for a User with file list permission", () => {
    const menus = (permissions: AuthzMe["permissions"]) =>
      flattenAuthorizedMenus(adminMenu, makeAuthz({ permissions }), zh.shell.quickNavigation);
    expect(menus([PERMISSIONS.SYSTEM_FILE_LIST])).toContainEqual(
      expect.objectContaining({ to: "/system/files", label: "文件管理", group: "系统管理" }),
    );
    expect(
      menus([PERMISSIONS.SYSTEM_FILE_UPLOAD, PERMISSIONS.SYSTEM_FILE_DOWNLOAD]).map(({ to }) => to),
    ).not.toContain("/system/files");
  });

  it("places AI Agent as the first directory group and limits menus and multilingual search to authorized pages", async () => {
    const superAdmin = makeAuthz({ isSuperAdmin: true });
    const allMenus = filterMenuTree(adminMenu, superAdmin);
    // Generated business groups can follow the built-in navigation.
    expect(allMenus.slice(0, 5).map((item) => item.id)).toEqual([
      "dashboard",
      "agent",
      "system",
      "monitor",
      "logs",
    ]);
    const agentChildren = allMenus.find((item) => item.id === "agent")?.children ?? [];
    expect(agentChildren.map((child) => child.to)).toEqual([
      "/agent/chat",
      "/agent/definitions",
      "/agent/knowledge",
      "/agent/skills",
      "/agent/mcp",
      "/agent/automations",
      "/agent/runs",
      "/agent/metering",
      "/agent/models",
      "/agent/settings",
    ]);
    expect(agentChildren.map((child) => child.section)).toEqual([
      "use",
      "build",
      "build",
      "build",
      "build",
      "operate",
      "operate",
      "operate",
      "configure",
      "configure",
    ]);
    const systemChildren = allMenus.find((item) => item.id === "system")?.children ?? [];
    // The generator appends business pages after the built-in System pages.
    const systemDefaults = systemChildren.slice(0, 10);
    expect(systemDefaults.map((child) => child.to)).toEqual([
      "/system/users",
      "/system/roles",
      "/system/access-diagnostics",
      "/system/departments",
      "/system/notices",
      "/system/files",
      "/system/webhooks",
      "/system/dictionaries",
      "/system/configs",
      "/system/settings",
    ]);
    expect(systemDefaults.map((child) => child.section)).toEqual([
      "identity",
      "identity",
      "identity",
      "identity",
      "resources",
      "resources",
      "resources",
      "configure",
      "configure",
      "configure",
    ]);
    const monitorChildren = allMenus.find((item) => item.id === "monitor")?.children ?? [];
    expect(monitorChildren.map((child) => child.to)).toEqual([
      "/monitor/online",
      "/monitor/server",
      "/monitor/cache",
      "/monitor/jobs",
      "/monitor/job-logs",
      "/monitor/queues",
      "/monitor/diagnostics",
    ]);
    expect(monitorChildren.map((child) => child.section)).toEqual([
      "runtime",
      "runtime",
      "runtime",
      "jobs",
      "jobs",
      "jobs",
      "runtime",
    ]);
    expect(systemChildren.map((child) => child.to)).not.toContain("/system/metering");

    const noAgentPermissions = makeAuthz({ permissions: [PERMISSIONS.SYSTEM_USER_LIST] });
    expect(filterMenuTree(adminMenu, noAgentPermissions).map((item) => item.id)).not.toContain(
      "agent",
    );

    const otherCatalogs = await Promise.all([
      loadAdminMessages("en-US"),
      loadAdminMessages("ja-JP"),
    ]);
    const restrictedCommands = [zh, ...otherCatalogs].flatMap((messages) =>
      flattenAuthorizedMenus(
        buildAdminMenuTree(messages),
        noAgentPermissions,
        messages.shell.quickNavigation,
      ),
    );
    expect(collectMenuSearchTerms(restrictedCommands).has("agent-chat")).toBe(false);
    expect(collectMenuSearchTerms(restrictedCommands).has("agent-knowledge")).toBe(false);
    expect(collectMenuSearchTerms(restrictedCommands).has("agent-models")).toBe(false);
    expect(collectMenuSearchTerms(restrictedCommands).has("agent-runs")).toBe(false);
    expect(collectMenuSearchTerms(restrictedCommands).has("agent-metering")).toBe(false);
    expect(collectMenuSearchTerms(restrictedCommands).has("agent-settings")).toBe(false);

    const translate = createAdminTranslator({
      locale: "zh-CN",
      timezone: "Asia/Shanghai",
      messages: zh,
    });
    expect(resolveAdminBreadcrumbs("/agent/chat", adminMenu, [], translate)).toEqual([
      { id: "dashboard", label: zh.shell.dashboard, to: "/" },
      { id: "agent", label: zh.permissions[PERMISSIONS.AGENT] },
      { id: "agent-chat", label: zh.permissions[PERMISSIONS.AGENT_CHAT] },
    ]);
    expect(resolveAdminBreadcrumbs("/agent/automations", adminMenu, [], translate)).toEqual([
      { id: "dashboard", label: zh.shell.dashboard, to: "/" },
      { id: "agent", label: zh.permissions[PERMISSIONS.AGENT] },
      { id: "agent-automations", label: zh.permissions[PERMISSIONS.AGENT_AUTOMATION_LIST] },
    ]);
    expect(resolveAdminBreadcrumbs("/agent/runs", adminMenu, [], translate)).toEqual([
      { id: "dashboard", label: zh.shell.dashboard, to: "/" },
      { id: "agent", label: zh.permissions[PERMISSIONS.AGENT] },
      { id: "agent-runs", label: zh.permissions[PERMISSIONS.AGENT_RUN_LIST] },
    ]);
  });

  it("includes Scheduled Job, Queue Board, and AI Agent prefixes in shared AUDIT_ACTION_MODULES", () => {
    const values = AUDIT_ACTION_MODULES.map((item) => item.value);
    expect(values).toContain("agent:");
    expect(values).toContain("monitor:job:");
    expect(values).toContain("monitor:queue:");
    expect(values).toContain("system:dict:");
    expect(values).toContain("system:config:");
  });

  it("renders <Can> children strictly according to effective permissions and mode", () => {
    const queryClient = new QueryClient();
    const partialAuthz = makeAuthz({ permissions: [PERMISSIONS.SYSTEM_USER_LIST] });

    const allowedHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <AuthzProvider initialAuthz={partialAuthz}>
          <Can permission={PERMISSIONS.SYSTEM_USER_LIST}>
            <button type="button">查看用户</button>
          </Can>
        </AuthzProvider>
      </QueryClientProvider>,
    );
    expect(allowedHtml).toContain("查看用户");

    const hiddenHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <AuthzProvider initialAuthz={partialAuthz}>
          <Can fallback={<span>无权操作</span>} permission={PERMISSIONS.SYSTEM_USER_DELETE}>
            <button type="button">删除用户</button>
          </Can>
        </AuthzProvider>
      </QueryClientProvider>,
    );
    expect(hiddenHtml).not.toContain("删除用户");
    expect(hiddenHtml).toContain("无权操作");

    const anyAllowedHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <AuthzProvider initialAuthz={partialAuthz}>
          <Can
            mode="ANY"
            permission={[PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_DELETE]}
          >
            <span>任一权限放行</span>
          </Can>
        </AuthzProvider>
      </QueryClientProvider>,
    );
    expect(anyAllowedHtml).toContain("任一权限放行");
  });

  it("redirects unauthorized route access to /403 while permitting authorized users and Super Admin", () => {
    expect(evaluatePermissionGuard(makeAuthz(), PERMISSIONS.SYSTEM_ROLE_LIST)).toEqual({
      allowed: false,
      redirectTo: "/403",
    });

    expect(
      evaluatePermissionGuard(
        makeAuthz({ permissions: [PERMISSIONS.SYSTEM_ROLE_LIST] }),
        PERMISSIONS.SYSTEM_ROLE_LIST,
      ),
    ).toEqual({ allowed: true });

    expect(
      evaluatePermissionGuard(makeAuthz({ isSuperAdmin: true }), PERMISSIONS.SYSTEM_ROLE_DELETE),
    ).toEqual({ allowed: true });

    const guard = requirePermission(PERMISSIONS.SYSTEM_ROLE_LIST);
    expect(() => guard({ context: { authz: makeAuthz() } })).toThrow();
    expect(() =>
      guard({ context: { authz: makeAuthz({ permissions: [PERMISSIONS.SYSTEM_ROLE_LIST] }) } }),
    ).not.toThrow();
  });
  it("shows Knowledge Bases and Agent Settings only with their own menu Permissions", () => {
    const menus = (permissions: AuthzMe["permissions"]) =>
      flattenAuthorizedMenus(adminMenu, makeAuthz({ permissions }), zh.shell.quickNavigation).map(
        ({ to }) => to,
      );
    expect(menus([PERMISSIONS.AGENT_KNOWLEDGE_LIST])).toContain("/agent/knowledge");
    expect(menus([PERMISSIONS.AGENT_KNOWLEDGE_UPDATE])).not.toContain("/agent/knowledge");
    expect(menus([PERMISSIONS.AGENT_SETTING_READ])).toContain("/agent/settings");
    expect(menus([PERMISSIONS.AGENT_SETTING_READ])).not.toContain("/system/settings");
    expect(
      menus([PERMISSIONS.SYSTEM_SETTING_READ, PERMISSIONS.AGENT_SETTING_UPDATE]),
    ).not.toContain("/agent/settings");
  });

  it("authorizes System Settings independently from System Config permissions", () => {
    const settingsReader = makeAuthz({ permissions: [PERMISSIONS.SYSTEM_SETTING_READ] });
    const systemMenu = filterMenuTree(adminMenu, settingsReader).find(({ id }) => id === "system");
    expect(systemMenu?.children?.map(({ to }) => to)).toEqual(["/system/settings"]);
    expect(evaluatePermissionGuard(settingsReader, PERMISSIONS.SYSTEM_SETTING_UPDATE)).toEqual({
      allowed: false,
      redirectTo: "/403",
    });

    const configReader = makeAuthz({ permissions: [PERMISSIONS.SYSTEM_CONFIG_LIST] });
    expect(evaluatePermissionGuard(configReader, PERMISSIONS.SYSTEM_SETTING_READ)).toEqual({
      allowed: false,
      redirectTo: "/403",
    });
  });
});
