import { PERMISSIONS } from "@workspace/shared";
import { describe, expect, it } from "vitest";

import {
  type AdminBootstrap,
  createAdminAuthBootstrap,
  DEFAULT_AUTH_CONFIG,
  evaluateProtectedRoute,
} from "./auth-bootstrap";

const sampleBootstrap: AdminBootstrap = {
  userId: "user_1",
  sessionId: "sess_1",
  username: "alice",
  name: "Alice",
  email: "alice@example.com",
  deptId: 10,
  impersonatedBy: null,
  departmentName: "研发部",
  roleNames: ["部门管理员"],
  hasPhone: false,
  locale: null,
  timezone: null,
  phoneMasked: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  authz: {
    userId: "user_1",
    deptId: 10,
    deptPath: "1.10",
    deptName: "研发部",
    isSuperAdmin: false,
    roleCodes: ["dept_mgr"],
    permissions: [PERMISSIONS.SYSTEM_USER_LIST],
    dataScopes: [{ roleId: 2, roleCode: "dept_mgr", dataScope: "DEPT", customDeptIds: [] }],
  },
};

describe("Admin auth bootstrap & protected route guards", () => {
  it("redirects unauthenticated requests to /login and preserves valid internal paths", () => {
    expect(evaluateProtectedRoute(null, "/system/users?page=2")).toEqual({
      allowed: false,
      redirectTo: "/login",
      search: { redirect: "/system/users?page=2" },
    });
  });

  it("omits redirect query param when unauthenticated target is root or unsafe", () => {
    expect(evaluateProtectedRoute(null, "/")).toEqual({
      allowed: false,
      redirectTo: "/login",
      search: {},
    });

    expect(evaluateProtectedRoute(null, "https://evil.com/steal")).toEqual({
      allowed: false,
      redirectTo: "/login",
      search: {},
    });
  });

  it("loads Session and Authorization Snapshot in a single bootstrap call without fabricating empty authz", async () => {
    let bootstrapCalls = 0;
    let authzCalls = 0;
    const impersonatedBootstrap: AdminBootstrap = {
      ...sampleBootstrap,
      impersonatedBy: "super_admin_1",
    };

    const bootstrap = createAdminAuthBootstrap({
      fetchBootstrap: async () => {
        bootstrapCalls += 1;
        return impersonatedBootstrap;
      },
      fetchAuthz: async () => {
        authzCalls += 1;
        return { status: "ok", data: impersonatedBootstrap.authz };
      },
      fetchAuthConfig: async () => DEFAULT_AUTH_CONFIG,
    });

    const decision = await bootstrap.loadSessionAndAuthz("/system/users");

    expect(bootstrapCalls).toBe(1);
    expect(authzCalls).toBe(0);
    expect(decision).toEqual({
      allowed: true,
      session: {
        userId: "user_1",
        sessionId: "sess_1",
        username: "alice",
        name: "Alice",
        email: "alice@example.com",
        deptId: 10,
        impersonatedBy: "super_admin_1",
        departmentName: "研发部",
        roleNames: ["部门管理员"],
        hasPhone: false,
        locale: null,
        timezone: null,
        phoneMasked: null,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      authz: impersonatedBootstrap.authz,
    });
  });

  it("fails closed to /login when bootstrap is null or malformed and preserves discriminated refresh states", async () => {
    const bootstrap = createAdminAuthBootstrap({
      fetchBootstrap: async () => null,
      fetchAuthz: async () => ({ status: "unauthenticated" }),
      fetchAuthConfig: async () => DEFAULT_AUTH_CONFIG,
    });

    const decision = await bootstrap.loadSessionAndAuthz("/system/roles");
    expect(decision).toEqual({
      allowed: false,
      redirectTo: "/login",
      search: { redirect: "/system/roles" },
    });
    expect(await bootstrap.refreshAuthz()).toEqual({ status: "unauthenticated" });
    expect(await bootstrap.getAuthConfig()).toEqual(DEFAULT_AUTH_CONFIG);

    // Malformed payload missing authz must fail closed instead of crashing AuthzProvider
    expect(
      evaluateProtectedRoute(
        { ...sampleBootstrap, authz: undefined as unknown as AdminBootstrap["authz"] },
        "/system/users",
      ),
    ).toEqual({
      allowed: false,
      redirectTo: "/login",
      search: { redirect: "/system/users" },
    });
  });
});
