import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  AUDIT_ACTION_MODULES,
  PERMISSION_CATALOG,
  PERMISSION_TYPES,
  PERMISSIONS,
} from "@workspace/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Can } from "../components/can";
import { type AuthzMe, AuthzProvider, evaluatePermissionGuard, requirePermission } from "./authz";
import {
  ADMIN_MENU_TREE,
  filterMenuTree,
  flattenAuthorizedMenus,
  MENU_LEAF_ICONS,
  MENU_LEAF_KEYWORDS,
} from "./menu";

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
  it("derives ADMIN_MENU_TREE from PERMISSION_CATALOG with complete keyword and icon coverage", () => {
    const catalogMenus = PERMISSION_CATALOG.filter((entry) => entry.type === PERMISSION_TYPES.MENU);
    const superFlattened = flattenAuthorizedMenus(
      ADMIN_MENU_TREE,
      makeAuthz({ isSuperAdmin: true }),
    );

    expect(superFlattened[0]?.to).toBe("/");
    expect(superFlattened[1]?.to).toBe("/components");
    expect(superFlattened.slice(2).map((item) => item.to)).toEqual(
      catalogMenus.map((entry) => entry.routeKey),
    );
    expect(superFlattened.slice(2).map((item) => item.label)).toEqual(
      catalogMenus.map((entry) => entry.name),
    );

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
  });

  it("recursively filters sidebar menus and prunes empty parent directories", () => {
    // 1. User with no permissions sees only Dashboard and Components; empty directories are pruned
    const noPermTree = filterMenuTree(ADMIN_MENU_TREE, makeAuthz());
    expect(noPermTree.map((item) => item.id)).toEqual(["dashboard", "components"]);

    // 2. Single-permission user sees Dashboard, Components, and only the parent directory containing that leaf
    const userOnlyTree = filterMenuTree(
      ADMIN_MENU_TREE,
      makeAuthz({ permissions: [PERMISSIONS.SYSTEM_USER_LIST] }),
    );
    expect(userOnlyTree.map((item) => item.id)).toEqual(["dashboard", "components", "system"]);
    expect(userOnlyTree[2]?.children?.map((child) => child.id)).toEqual(["system-users"]);

    const jobLogOnlyTree = filterMenuTree(
      ADMIN_MENU_TREE,
      makeAuthz({ permissions: [PERMISSIONS.MONITOR_JOB_LOG_LIST] }),
    );
    expect(jobLogOnlyTree.map((item) => item.id)).toEqual(["dashboard", "components", "monitor"]);
    expect(jobLogOnlyTree[2]?.children?.map((child) => child.id)).toEqual(["monitor-job-logs"]);
  });

  it("includes Scheduled Job and Queue Board prefixes in shared AUDIT_ACTION_MODULES", () => {
    const values = AUDIT_ACTION_MODULES.map((item) => item.value);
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
});
