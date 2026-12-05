import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import { createAuth } from "@workspace/auth/server";
import { createDb, createDbPool, migrateDatabase, schema } from "@workspace/db";
import {
  ALL_PERMISSION_CODES,
  ERROR_CODES,
  errorResponseSchema,
  PERMISSION_CATALOG,
  PERMISSIONS,
} from "@workspace/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createApp } from "./app";
import { createRedisClient } from "./lib/redis";
import { seedSystem } from "./lib/seed";
import { createAuthMiddleware } from "./middlewares/auth";
import { requirePermission } from "./middlewares/permission";
import { authzSnapshotKey, createAuthzService } from "./modules/authz/service";

const TEST_BASE_URL = "http://localhost:3000";
const TEST_SECRET = "test_secret_with_at_least_32_characters_for_better_auth";

function extractCookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

describe("Spec 03-01 — Org/RBAC schema, idempotent seed & Redis Authorization Snapshot (Testcontainers PG 17 + Redis 7)", () => {
  let pgContainer: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let redisContainer: Awaited<ReturnType<RedisContainer["start"]>>;
  let pool: ReturnType<typeof createDbPool>;
  let db: ReturnType<typeof createDb>;
  let redis: ReturnType<typeof createRedisClient>;
  let auth: ReturnType<typeof createAuth>;
  let authzService: ReturnType<typeof createAuthzService>;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    [pgContainer, redisContainer] = await Promise.all([
      new PostgreSqlContainer("postgres:17-alpine").start(),
      new RedisContainer("redis:7-alpine").start(),
    ]);

    pool = createDbPool(pgContainer.getConnectionUri());
    db = createDb(pool);
    await migrateDatabase(db);

    redis = createRedisClient(redisContainer.getConnectionUrl());
    auth = createAuth({
      db,
      redis,
      secret: TEST_SECRET,
      baseURL: TEST_BASE_URL,
    });
    authzService = createAuthzService(db, redis);
    app = createApp({ pool, db, redis, auth, authzService });

    const authMiddleware = createAuthMiddleware({ auth, pool, authzService });
    app.get(
      "/api/test/perm-all",
      authMiddleware,
      requirePermission([PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_UPDATE], "ALL"),
      (c) => c.json({ ok: true }),
    );
    app.get(
      "/api/test/perm-any",
      authMiddleware,
      requirePermission([PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_ROLE_LIST], "ANY"),
      (c) => c.json({ ok: true }),
    );
  });

  afterAll(async () => {
    await Promise.allSettled([
      redis?.quit(),
      pool?.end(),
      pgContainer?.stop(),
      redisContainer?.stop(),
    ]);
  });

  it("runs seedSystem idempotently without duplicating records or overwriting custom role bindings", async () => {
    const first = await seedSystem({ db, auth });
    expect(first.createdSuperAdmin).toBe(true);
    expect(first.syncedPermissionCount).toBe(PERMISSION_CATALOG.length);
    expect(first.rootDepartment.path).toBe(String(first.rootDepartment.id));

    // Add a custom role and assign it to the super admin user
    const [customRole] = await db
      .insert(schema.sysRoles)
      .values({ code: "auditor", name: "审计专员", dataScope: "DEPT", status: "active" })
      .returning();
    expect(customRole).toBeDefined();
    await db.insert(schema.sysUserRoles).values({
      userId: first.superAdminUserId,
      roleId: customRole!.id,
    });

    // Re-running seed must be idempotent and preserve custom bindings
    const second = await seedSystem({ db, auth });
    expect(second.createdSuperAdmin).toBe(false);
    expect(second.rootDepartment.id).toBe(first.rootDepartment.id);
    expect(second.superAdminRole.id).toBe(first.superAdminRole.id);
    expect(second.superAdminUserId).toBe(first.superAdminUserId);

    const deptCount = await pool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM sys_departments WHERE parent_id IS NULL",
    );
    const permCount = await pool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM sys_permissions",
    );
    const userRoles = await db
      .select()
      .from(schema.sysUserRoles)
      .where(eq(schema.sysUserRoles.userId, first.superAdminUserId));

    expect(deptCount.rows[0]?.count).toBe("1");
    expect(Number(permCount.rows[0]?.count)).toBe(PERMISSION_CATALOG.length);
    expect(userRoles.map((r) => r.roleId)).toContain(customRole!.id);
    expect(userRoles.map((r) => r.roleId)).toContain(first.superAdminRole.id);
  });

  it("grants Super Admin bypass on requirePermission and returns full snapshot on GET /api/authz/me", async () => {
    const signInRes = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "198.51.100.1",
      },
      body: JSON.stringify({ username: "admin", password: "Admin123!" }),
    });
    expect(signInRes.status).toBe(200);
    const cookie = extractCookieHeader(signInRes);

    const authzRes = await app.request("/api/authz/me", { headers: { cookie } });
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

    // Verify Redis holds authz:user:{userId} snapshot
    expect(await redis.get(authzSnapshotKey(authz.userId))).toBeTruthy();

    expect((await app.request("/api/test/perm-all", { headers: { cookie } })).status).toBe(200);
    expect((await app.request("/api/test/perm-any", { headers: { cookie } })).status).toBe(200);
  });

  it("enforces ALL/ANY permission checks and applies precision snapshot invalidation immediately without dropping Session", async () => {
    const seeded = await seedSystem({ db, auth });

    // Create child department under root
    const [childDept] = await db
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
    await db
      .update(schema.sysDepartments)
      .set({ path: childPath })
      .where(eq(schema.sysDepartments.id, childDept!.id));

    // Create Role with ONLY system:user:list initially
    const [operatorRole] = await db
      .insert(schema.sysRoles)
      .values({ code: "dept_viewer", name: "部门查看员", dataScope: "DEPT", status: "active" })
      .returning();
    const [userListPerm] = await db
      .select()
      .from(schema.sysPermissions)
      .where(eq(schema.sysPermissions.code, PERMISSIONS.SYSTEM_USER_LIST));
    const [userUpdatePerm] = await db
      .select()
      .from(schema.sysPermissions)
      .where(eq(schema.sysPermissions.code, PERMISSIONS.SYSTEM_USER_UPDATE));

    await db.insert(schema.sysRolePermissions).values({
      roleId: operatorRole!.id,
      permissionId: userListPerm!.id,
    });

    const regularUser = await auth.api.createUser({
      body: {
        email: "viewer@example.com",
        password: "Password123!",
        name: "Viewer User",
        data: { username: "viewer", deptId: childDept!.id },
      },
    });
    await db.insert(schema.sysUserRoles).values({
      userId: regularUser.user.id,
      roleId: operatorRole!.id,
    });

    const signInRes = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "198.51.100.2",
      },
      body: JSON.stringify({ username: "viewer", password: "Password123!" }),
    });
    expect(signInRes.status).toBe(200);
    const cookie = extractCookieHeader(signInRes);

    // Holds user:list ONLY -> passes ANY([user:list, role:list]), fails ALL([user:list, user:update])
    expect((await app.request("/api/test/perm-any", { headers: { cookie } })).status).toBe(200);
    const deniedAll = await app.request("/api/test/perm-all", { headers: { cookie } });
    expect(deniedAll.status).toBe(403);
    expect(errorResponseSchema.parse(await deniedAll.json()).code).toBe(ERROR_CODES.FORBIDDEN);

    // Grant system:user:update to the role and invalidate snapshot by role
    await db.insert(schema.sysRolePermissions).values({
      roleId: operatorRole!.id,
      permissionId: userUpdatePerm!.id,
    });
    const deletedByRole = await authzService.invalidateByRole(operatorRole!.id);
    expect(deletedByRole).toBe(1);

    // Same existing Session cookie IMMEDIATELY passes ALL without re-login!
    expect((await app.request("/api/test/perm-all", { headers: { cookie } })).status).toBe(200);
    expect((await app.request("/api/me", { headers: { cookie } })).status).toBe(200);

    // Revoke system:user:list and invalidate by Department subtree -> immediately returns 403 while Session stays alive
    await db
      .delete(schema.sysRolePermissions)
      .where(
        and(
          eq(schema.sysRolePermissions.roleId, operatorRole!.id),
          eq(schema.sysRolePermissions.permissionId, userListPerm!.id),
        ),
      );
    const deletedBySubtree = await authzService.invalidateByDeptSubtree(seeded.rootDepartment.path);
    expect(deletedBySubtree).toBeGreaterThanOrEqual(1);

    expect((await app.request("/api/test/perm-any", { headers: { cookie } })).status).toBe(403);
    expect((await app.request("/api/test/perm-all", { headers: { cookie } })).status).toBe(403);
    // Session is untouched!
    expect((await app.request("/api/me", { headers: { cookie } })).status).toBe(200);
  });
});
