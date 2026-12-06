import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PERMISSIONS } from "@workspace/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Can } from "../components/can";
import { type AuthzMe, AuthzProvider, evaluatePermissionGuard } from "./authz";
import { ADMIN_MENU_TREE, filterMenuTree, flattenAuthorizedMenus } from "./menu";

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

describe("Spec 03-03 — RBAC menu filtering, <Can>, and /403 route permission guard", () => {
  it("recursively filters static sidebar menu tree and prunes empty parent directories", () => {
    // 1. User with no permissions sees only Dashboard; empty "系统管理" directory is pruned
    const noPermTree = filterMenuTree(ADMIN_MENU_TREE, makeAuthz());
    expect(noPermTree.map((item) => item.id)).toEqual(["dashboard"]);

    // 2. User with only system:user:list sees Dashboard + 系统管理 -> 用户管理 only
    const userOnlyTree = filterMenuTree(
      ADMIN_MENU_TREE,
      makeAuthz({ permissions: [PERMISSIONS.SYSTEM_USER_LIST] }),
    );
    expect(userOnlyTree.map((item) => item.id)).toEqual(["dashboard", "system"]);
    expect(userOnlyTree[1]?.children?.map((child) => child.id)).toEqual(["system-users"]);

    // 3. Super Admin sees full menu tree and full flattened Cmd+K items
    const superTree = filterMenuTree(ADMIN_MENU_TREE, makeAuthz({ isSuperAdmin: true }));
    expect(superTree.map((item) => item.id)).toEqual(["dashboard", "system", "logs", "monitor"]);
    expect(superTree[1]?.children?.map((child) => child.id)).toEqual([
      "system-departments",
      "system-roles",
      "system-users",
      "system-dictionaries",
      "system-configs",
      "system-notices",
    ]);
    expect(superTree[2]?.children?.map((child) => child.id)).toEqual(["logs-audit", "logs-login"]);
    expect(superTree[3]?.children?.map((child) => child.id)).toEqual([
      "monitor-online",
      "monitor-cache",
      "monitor-server",
      "monitor-jobs",
      "monitor-job-logs",
    ]);
    expect(
      flattenAuthorizedMenus(ADMIN_MENU_TREE, makeAuthz({ isSuperAdmin: true })).map((i) => i.to),
    ).toEqual([
      "/",
      "/system/departments",
      "/system/roles",
      "/system/users",
      "/system/dictionaries",
      "/system/configs",
      "/system/notices",
      "/logs/audit",
      "/logs/login",
      "/monitor/online",
      "/monitor/cache",
      "/monitor/server",
      "/monitor/jobs",
      "/monitor/job-logs",
    ]);

    const jobLogOnlyTree = filterMenuTree(
      ADMIN_MENU_TREE,
      makeAuthz({ permissions: [PERMISSIONS.MONITOR_JOB_LOG_LIST] }),
    );
    expect(jobLogOnlyTree.map((item) => item.id)).toEqual(["dashboard", "monitor"]);
    expect(jobLogOnlyTree[1]?.children?.map((child) => child.id)).toEqual(["monitor-job-logs"]);

    const jobOnlyTree = filterMenuTree(
      ADMIN_MENU_TREE,
      makeAuthz({ permissions: [PERMISSIONS.MONITOR_JOB_LIST] }),
    );
    expect(jobOnlyTree.map((item) => item.id)).toEqual(["dashboard", "monitor"]);
    expect(jobOnlyTree[1]?.children?.map((child) => child.id)).toEqual(["monitor-jobs"]);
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
  });
});
