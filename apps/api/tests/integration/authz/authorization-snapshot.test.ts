import { schema } from "@workspace/db";
import {
  ALL_PERMISSION_CODES,
  type AuthzSnapshot,
  DATA_SCOPES,
  SUPER_ADMIN_ROLE_CODE,
  ERROR_CODES,
  errorResponseSchema,
  PERMISSION_CATALOG,
  PERMISSIONS,
} from "@workspace/shared";
import { siteNameSetting } from "@workspace/shared/settings";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { seedSystem } from "../../../src/lib/seed";
import { requirePermission } from "../../../src/middlewares/permission";
import {
  assertRoleGovernableByActor,
  authzSnapshotKey,
  verifyTargetUserGovernable,
} from "../../../src/modules/authz/service";
import { type ApiTestHarness, createApiTestHarness } from "../../support/harness";
import { pauseDatabaseRead } from "../../support/pause-database-read";

describe("Spec 03-01 — Org/RBAC schema, idempotent seed & Redis Authorization Snapshot (Testcontainers PG 17 + Redis 7)", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness();

    harness.app.use("/api/test/perm-all", ...harness.protect());
    harness.app.get(
      "/api/test/perm-all",
      requirePermission([PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_UPDATE], "ALL"),
      (c) => c.json({ ok: true }),
    );
    harness.app.use("/api/test/perm-any", ...harness.protect());
    harness.app.get(
      "/api/test/perm-any",
      requirePermission([PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_ROLE_LIST], "ANY"),
      (c) => c.json({ ok: true }),
    );
  });

  afterAll(async () => {
    await harness?.dispose();
  });

  it("runs seedSystem idempotently without duplicating records or overwriting custom role bindings", async () => {
    const first = await seedSystem({ db: harness.db });
    expect(first.createdSuperAdmin).toBe(true);
    expect(first.syncedPermissionCount).toBe(PERMISSION_CATALOG.length);
    expect(first.seededDictionaryCount).toBe(5);
    expect(first.rootDepartment.path).toBe(String(first.rootDepartment.id));

    expect(
      await harness.db
        .select()
        .from(schema.sysConfigs)
        .where(eq(schema.sysConfigs.configKey, siteNameSetting.key)),
    ).toEqual([]);
    await harness.db.insert(schema.sysConfigs).values({
      configKey: siteNameSetting.key,
      name: siteNameSetting.name,
      configValue: "Custom Portal",
      isBuiltin: true,
    });

    // Add a custom role and assign it to the super admin user
    const [customRole] = await harness.db
      .insert(schema.sysRoles)
      .values({ code: "auditor", name: "审计专员", dataScope: "DEPT", status: "active" })
      .returning();
    expect(customRole).toBeDefined();
    await harness.db.insert(schema.sysUserRoles).values({
      userId: first.superAdminUserId,
      roleId: customRole!.id,
    });

    // Re-running seed must be idempotent and preserve custom bindings & config values
    const second = await seedSystem({ db: harness.db });
    expect(second.createdSuperAdmin).toBe(false);
    expect(second.rootDepartment.id).toBe(first.rootDepartment.id);
    expect(second.superAdminRole.id).toBe(first.superAdminRole.id);
    expect(second.superAdminUserId).toBe(first.superAdminUserId);

    const deptCount = await harness.pool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM sys_departments WHERE parent_id IS NULL",
    );
    const permCount = await harness.pool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM sys_permissions",
    );
    const dictCount = await harness.pool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM sys_dict_types",
    );
    const [sysNameConfig] = await harness.db
      .select()
      .from(schema.sysConfigs)
      .where(eq(schema.sysConfigs.configKey, siteNameSetting.key));
    const userRoles = await harness.db
      .select()
      .from(schema.sysUserRoles)
      .where(eq(schema.sysUserRoles.userId, first.superAdminUserId));

    expect(deptCount.rows[0]?.count).toBe("1");
    expect(Number(permCount.rows[0]?.count)).toBe(PERMISSION_CATALOG.length);
    expect(Number(dictCount.rows[0]?.count)).toBe(5);
    expect(sysNameConfig?.configValue).toBe("Custom Portal");
    expect(userRoles.map((r) => r.roleId)).toContain(customRole!.id);
    expect(userRoles.map((r) => r.roleId)).toContain(first.superAdminRole.id);
  });

  it("grants Super Admin bypass on requirePermission and returns full snapshot on GET /api/authz/me", async () => {
    const adminSession = await harness.signIn("admin", "Aa123456!");

    const authzRes = await adminSession.request("/api/authz/me");
    expect(authzRes.status).toBe(200);
    const authz = (await authzRes.json()) as {
      userId: string;
      isSuperAdmin: boolean;
      permissions: string[];
      deptPath: string | null;
      dataScopes: Array<{ dataScope: string }>;
    };
    expect(authz.isSuperAdmin).toBe(true);
    expect(authz.permissions).toHaveLength(ALL_PERMISSION_CODES.length);
    expect(authz.deptPath).toBeTruthy();
    expect(authz.dataScopes[0]?.dataScope).toBe("ALL");

    // GET /api/me returns the exact same Authorization Snapshot in 1 RTT alongside Session metadata
    const meRes = await adminSession.request("/api/me");
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as {
      userId: string;
      username: string;
      authz: typeof authz;
    };
    expect(me.userId).toBe(authz.userId);
    expect(me.username).toBe("admin");
    expect(me.authz).toEqual(authz);

    // Verify Redis holds {authz}:user:{userId} snapshot
    expect(await harness.redis.get(authzSnapshotKey(authz.userId))).toBeTruthy();

    expect((await adminSession.request("/api/test/perm-all")).status).toBe(200);
    expect((await adminSession.request("/api/test/perm-any")).status).toBe(200);
  });

  it("enforces ALL/ANY permission checks and applies precision snapshot invalidation immediately without dropping Session", async () => {
    const seeded = await seedSystem({ db: harness.db });

    // Create child department under root
    const [childDept] = await harness.db
      .insert(schema.sysDepartments)
      .values({
        parentId: seeded.rootDepartment.id,
        name: "研发部",
        path: "0",
        sortOrder: 1,
        status: "active",
      })
      .returning();
    const childPath = `${seeded.rootDepartment.path}.${childDept!.id}`;
    await harness.db
      .update(schema.sysDepartments)
      .set({ path: childPath })
      .where(eq(schema.sysDepartments.id, childDept!.id));

    // Create Role with ONLY system:user:list initially
    const [operatorRole] = await harness.db
      .insert(schema.sysRoles)
      .values({ code: "dept_viewer", name: "部门查看员", dataScope: "DEPT", status: "active" })
      .returning();
    const [userListPerm] = await harness.db
      .select()
      .from(schema.sysPermissions)
      .where(eq(schema.sysPermissions.code, PERMISSIONS.SYSTEM_USER_LIST));
    await harness.db.insert(schema.sysRolePermissions).values({
      roleId: operatorRole!.id,
      permissionId: userListPerm!.id,
    });

    const regularUser = await harness.createUser({
      email: "viewer@example.com",
      password: "Password123!",
      name: "Viewer User",
      username: "viewer",
      deptId: childDept!.id,
    });
    await harness.db.insert(schema.sysUserRoles).values({
      userId: regularUser.id,
      roleId: operatorRole!.id,
    });

    const viewerSession = await harness.signIn("viewer", "Password123!");

    // Holds user:list ONLY -> passes ANY([user:list, role:list]), fails ALL([user:list, user:update])
    expect((await viewerSession.request("/api/test/perm-any")).status).toBe(200);
    const deniedAll = await viewerSession.request("/api/test/perm-all");
    expect(deniedAll.status).toBe(403);
    expect(errorResponseSchema.parse(await deniedAll.json()).code).toBe(ERROR_CODES.FORBIDDEN);

    const adminSession = await harness.signIn(seeded.superAdminUsername, "Aa123456!");
    const rolePath = `/api/roles/${operatorRole!.id}`;
    const grant = await adminSession.json(rolePath, "PATCH", {
      permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_UPDATE],
    });
    expect(grant.status).toBe(200);

    expect((await viewerSession.request("/api/test/perm-all")).status).toBe(200);
    expect((await viewerSession.request("/api/me")).status).toBe(200);

    await harness.authzService.invalidateUser(regularUser.id);
    const paused = pauseDatabaseRead(harness.pool, (sql) =>
      sql.includes('from "sys_role_permissions"'),
    );
    const inFlight = harness.authzService.getSnapshot(regularUser.id);
    try {
      await paused.started;
      const revoke = await adminSession.json(rolePath, "PATCH", {
        permissionCodes: [PERMISSIONS.SYSTEM_USER_UPDATE],
      });
      expect(revoke.status).toBe(200);
    } finally {
      paused.release();
    }
    expect((await inFlight).permissions).toContain(PERMISSIONS.SYSTEM_USER_LIST);
    expect(await harness.redis.get(authzSnapshotKey(regularUser.id))).toBeNull();

    expect((await viewerSession.request("/api/test/perm-any")).status).toBe(403);
    expect((await viewerSession.request("/api/test/perm-all")).status).toBe(403);
    // Session is untouched!
    expect((await viewerSession.request("/api/me")).status).toBe(200);

    // Rolled-back withTransaction must NOT purge Redis Authorization Snapshot, while committed tx does
    await harness.authzService.getSnapshot(regularUser.id);
    expect(await harness.redis.get(authzSnapshotKey(regularUser.id))).toBeTruthy();

    await expect(
      harness.authzService.withTransaction(async (_tx, invalidate) => {
        invalidate.user(regularUser.id);
        throw new Error("Simulated rollback");
      }),
    ).rejects.toThrow("Simulated rollback");
    expect(await harness.redis.get(authzSnapshotKey(regularUser.id))).toBeTruthy();

    await harness.authzService.withTransaction(async (_tx, invalidate) => {
      invalidate.user(regularUser.id);
    });
    expect(await harness.redis.get(authzSnapshotKey(regularUser.id))).toBeNull();
  });
  it("enforces Permission, anchored Data Scope and Super Admin governance at the authorization interface", async () => {
    const seeded = await seedSystem({ db: harness.db });
    const root = seeded.rootDepartment;
    const [child] = await harness.db
      .insert(schema.sysDepartments)
      .values({
        name: "Governance scope",
        path: `${root.path}.8000`,
        parentId: root.id,
      })
      .returning();
    const actor: AuthzSnapshot = {
      userId: "dept-actor",
      deptId: child!.id,
      deptPath: child!.path,
      deptName: child!.name,
      isSuperAdmin: false,
      permissions: [PERMISSIONS.SYSTEM_USER_LIST],
      roleIds: [],
      roleCodes: [],
      dataScopes: [
        {
          roleId: 98,
          roleCode: "dept-actor",
          dataScope: DATA_SCOPES.DEPT_AND_CHILD,
          customDeptIds: [],
        },
        {
          roleId: 99,
          roleCode: "root-custom",
          dataScope: DATA_SCOPES.CUSTOM,
          customDeptIds: [root.id],
        },
      ],
    };
    const admin = await harness.authzService.getSnapshot(seeded.superAdminUserId);
    const custom = { code: "operator", dataScope: DATA_SCOPES.DEPT_AND_CHILD };
    const bindings = { permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST], customDeptIds: [] };
    await expect(
      assertRoleGovernableByActor(harness.db, actor, custom, bindings, {
        anchor: { targetDeptId: child!.id, targetDeptPath: child!.path },
      }),
    ).resolves.toBeUndefined();
    await expect(
      assertRoleGovernableByActor(harness.db, actor, custom, bindings, {
        anchor: { targetDeptId: root.id, targetDeptPath: root.path },
      }),
    ).rejects.toMatchObject({ messageKey: "errors.scopeOutsideDepartmentTree" });
    await expect(
      assertRoleGovernableByActor(harness.db, actor, custom, {
        ...bindings,
        permissionCodes: [PERMISSIONS.SYSTEM_ROLE_DELETE],
      }),
    ).rejects.toMatchObject({ messageKey: "errors.scopePermissions" });
    await expect(
      assertRoleGovernableByActor(
        harness.db,
        admin,
        {
          ...custom,
          code: SUPER_ADMIN_ROLE_CODE,
        },
        bindings,
        { changingRole: true },
      ),
    ).rejects.toMatchObject({ messageKey: "errors.superAdminRoleProtected" });
    await expect(
      verifyTargetUserGovernable(harness.db, seeded.superAdminUserId, actor),
    ).rejects.toMatchObject({ messageKey: "errors.superAdminUserProtected" });
    await expect(
      verifyTargetUserGovernable(harness.db, seeded.superAdminUserId, admin, {
        isImpersonation: true,
      }),
    ).rejects.toMatchObject({ messageKey: "errors.superAdminImpersonation" });
  });
});
