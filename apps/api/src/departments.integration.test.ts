import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import { createAuth } from "@workspace/auth/server";
import {
  buildDataScopeFilter,
  createDb,
  createDbPool,
  migrateDatabase,
  schema,
} from "@workspace/db";
import { DATA_SCOPES, ERROR_CODES, errorResponseSchema, PERMISSIONS } from "@workspace/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createApp } from "./app";
import { createRedisClient } from "./lib/redis";
import { seedSystem } from "./lib/seed";
import { authzSnapshotKey, createAuthzService } from "./modules/authz/service";

const TEST_BASE_URL = "http://localhost:3000";
const TEST_SECRET = "test_secret_with_at_least_32_characters_for_better_auth";

function extractCookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

interface DeptResponse {
  id: number;
  parentId: number | null;
  name: string;
  path: string;
  sortOrder: number;
  status: "active" | "disabled";
}

describe("Spec 03-04 — Department CRUD, atomic ltree move & subtree authz invalidation (Testcontainers PG 17 + Redis 7)", () => {
  let pgContainer: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let redisContainer: Awaited<ReturnType<RedisContainer["start"]>>;
  let pool: ReturnType<typeof createDbPool>;
  let db: ReturnType<typeof createDb>;
  let redis: ReturnType<typeof createRedisClient>;
  let auth: ReturnType<typeof createAuth>;
  let authzService: ReturnType<typeof createAuthzService>;
  let app: ReturnType<typeof createApp>;
  let adminCookie: string;
  let rootDeptId: number;
  let rootDeptPath: string;

  async function createDept(parentId: number, name: string, sortOrder = 0): Promise<DeptResponse> {
    const res = await app.request("/api/departments", {
      method: "POST",
      headers: {
        cookie: adminCookie,
        "content-type": "application/json",
      },
      body: JSON.stringify({ parentId, name, sortOrder }),
    });
    expect(res.status).toBe(201);
    return (await res.json()) as DeptResponse;
  }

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

    const seeded = await seedSystem({ db, auth });
    rootDeptId = seeded.rootDepartment.id;
    rootDeptPath = seeded.rootDepartment.path;

    const signIn = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "198.51.100.10",
      },
      body: JSON.stringify({ username: "admin", password: "Admin123!" }),
    });
    expect(signIn.status).toBe(200);
    adminCookie = extractCookieHeader(signIn);
  });

  afterAll(async () => {
    await Promise.allSettled([
      redis?.quit(),
      pool?.end(),
      pgContainer?.stop(),
      redisContainer?.stop(),
    ]);
  });

  it("atomically moves a multi-level subtree, updates descendant ltree paths, invalidates subtree authz snapshots, and reflects new DEPT_AND_CHILD scope immediately", async () => {
    const east = await createDept(rootDeptId, "华东区", 1);
    const west = await createDept(rootDeptId, "华西区", 2);
    const eastDev = await createDept(east.id, "华东研发部", 1);
    const eastFe = await createDept(eastDev.id, "前端小组", 1);

    expect(eastFe.path).toBe(`${rootDeptPath}.${east.id}.${eastDev.id}.${eastFe.id}`);

    // Create users inside East, West, EastDev, and EastFe
    const feUser = await auth.api.createUser({
      body: {
        email: "fe@example.com",
        password: "Password123!",
        name: "FE User",
        data: { username: "feuser", deptId: eastFe.id },
      },
    });
    const eastMgr = await auth.api.createUser({
      body: {
        email: "eastmgr@example.com",
        password: "Password123!",
        name: "East Manager",
        data: { username: "eastmgr", deptId: east.id },
      },
    });
    const westMgr = await auth.api.createUser({
      body: {
        email: "westmgr@example.com",
        password: "Password123!",
        name: "West Manager",
        data: { username: "westmgr", deptId: west.id },
      },
    });

    // Assign DEPT_AND_CHILD role to East Manager & West Manager
    const [subtreeRole] = await db
      .insert(schema.sysRoles)
      .values({ code: "region_lead", name: "区域负责人", dataScope: DATA_SCOPES.DEPT_AND_CHILD })
      .returning();
    await db.insert(schema.sysUserRoles).values([
      { userId: eastMgr.user.id, roleId: subtreeRole!.id },
      { userId: westMgr.user.id, roleId: subtreeRole!.id },
    ]);

    // Warm FE user's Redis Authorization Snapshot by signing in and hitting /api/authz/me
    const feSignIn = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "198.51.100.11",
      },
      body: JSON.stringify({ username: "feuser", password: "Password123!" }),
    });
    expect(feSignIn.status).toBe(200);
    const feCookie = extractCookieHeader(feSignIn);

    const beforeAuthzRes = await app.request("/api/authz/me", { headers: { cookie: feCookie } });
    expect(((await beforeAuthzRes.json()) as { deptPath: string }).deptPath).toBe(eastFe.path);
    expect(await redis.get(authzSnapshotKey(feUser.user.id))).toBeTruthy();

    // Before move: East Manager sees feUser, West Manager does NOT
    const userCols = { deptId: schema.user.deptId, createdBy: schema.user.createdBy };
    const eastSnapBefore = await authzService.getSnapshot(eastMgr.user.id);
    const westSnapBefore = await authzService.getSnapshot(westMgr.user.id);
    const eastVisibleBefore = (
      await db
        .select({ id: schema.user.id })
        .from(schema.user)
        .where(buildDataScopeFilter(userCols, eastSnapBefore))
    ).map((r) => r.id);
    const westVisibleBefore = (
      await db
        .select({ id: schema.user.id })
        .from(schema.user)
        .where(buildDataScopeFilter(userCols, westSnapBefore))
    ).map((r) => r.id);
    expect(eastVisibleBefore).toContain(feUser.user.id);
    expect(westVisibleBefore).not.toContain(feUser.user.id);

    // Move EastDev (carrying EastFe) under West
    const moveRes = await app.request(`/api/departments/${eastDev.id}/move`, {
      method: "POST",
      headers: {
        cookie: adminCookie,
        "content-type": "application/json",
      },
      body: JSON.stringify({ targetParentId: west.id }),
    });
    expect(moveRes.status).toBe(200);
    const movedEastDev = (await moveRes.json()) as DeptResponse;
    expect(movedEastDev.parentId).toBe(west.id);
    expect(movedEastDev.path).toBe(`${rootDeptPath}.${west.id}.${eastDev.id}`);

    // Descendant EastFe path updated atomically!
    const [refreshedFe] = await db
      .select()
      .from(schema.sysDepartments)
      .where(eq(schema.sysDepartments.id, eastFe.id));
    const expectedNewFePath = `${rootDeptPath}.${west.id}.${eastDev.id}.${eastFe.id}`;
    expect(refreshedFe?.path).toBe(expectedNewFePath);

    // FE user's Redis snapshot was invalidated (must be null until re-fetched) while Session stays alive
    expect(await redis.get(authzSnapshotKey(feUser.user.id))).toBeNull();
    const afterAuthzRes = await app.request("/api/authz/me", { headers: { cookie: feCookie } });
    expect(afterAuthzRes.status).toBe(200);
    expect(((await afterAuthzRes.json()) as { deptPath: string }).deptPath).toBe(expectedNewFePath);

    // Immediately after move: West Manager sees feUser, East Manager NO LONGER sees feUser!
    const eastVisibleAfter = (
      await db
        .select({ id: schema.user.id })
        .from(schema.user)
        .where(buildDataScopeFilter(userCols, eastSnapBefore))
    ).map((r) => r.id);
    const westVisibleAfter = (
      await db
        .select({ id: schema.user.id })
        .from(schema.user)
        .where(buildDataScopeFilter(userCols, westSnapBefore))
    ).map((r) => r.id);
    expect(eastVisibleAfter).not.toContain(feUser.user.id);
    expect(westVisibleAfter).toContain(feUser.user.id);
  });

  it("rejects cycle moves (self, direct child, grandchild) and root moves without corrupting the tree", async () => {
    const branch = await createDept(rootDeptId, "循环校验分支");
    const child = await createDept(branch.id, "子部门");
    const grandChild = await createDept(child.id, "孙部门");

    for (const targetParentId of [branch.id, child.id, grandChild.id]) {
      const res = await app.request(`/api/departments/${branch.id}/move`, {
        method: "POST",
        headers: { cookie: adminCookie, "content-type": "application/json" },
        body: JSON.stringify({ targetParentId }),
      });
      expect(res.status).toBe(409);
      expect(errorResponseSchema.parse(await res.json()).code).toBe(ERROR_CODES.CONFLICT);
    }

    // Root move is also rejected
    const rootMove = await app.request(`/api/departments/${rootDeptId}/move`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ targetParentId: branch.id }),
    });
    expect(rootMove.status).toBe(409);

    // Tree paths remain completely intact
    const [refreshedGrandChild] = await db
      .select()
      .from(schema.sysDepartments)
      .where(eq(schema.sysDepartments.id, grandChild.id));
    expect(refreshedGrandChild?.path).toBe(
      `${rootDeptPath}.${branch.id}.${child.id}.${grandChild.id}`,
    );
  });

  it("rejects deleting root, parent with children, or department with assigned Users, and allows deleting empty leaf", async () => {
    // Root delete blocked
    const delRoot = await app.request(`/api/departments/${rootDeptId}`, {
      method: "DELETE",
      headers: { cookie: adminCookie },
    });
    expect(delRoot.status).toBe(409);

    const parent = await createDept(rootDeptId, "待删父部门");
    const leaf = await createDept(parent.id, "待删叶子部门");

    // Parent with child blocked
    const delParent = await app.request(`/api/departments/${parent.id}`, {
      method: "DELETE",
      headers: { cookie: adminCookie },
    });
    expect(delParent.status).toBe(409);

    // Assign user to leaf -> delete blocked
    const u = await auth.api.createUser({
      body: {
        email: "leafuser@example.com",
        password: "Password123!",
        name: "Leaf User",
        data: { username: "leafuser", deptId: leaf.id },
      },
    });
    const delOccupiedLeaf = await app.request(`/api/departments/${leaf.id}`, {
      method: "DELETE",
      headers: { cookie: adminCookie },
    });
    expect(delOccupiedLeaf.status).toBe(409);

    // Move user out of leaf -> deleting leaf and then parent succeeds
    await db.update(schema.user).set({ deptId: rootDeptId }).where(eq(schema.user.id, u.user.id));

    expect(
      (
        await app.request(`/api/departments/${leaf.id}`, {
          method: "DELETE",
          headers: { cookie: adminCookie },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(`/api/departments/${parent.id}`, {
          method: "DELETE",
          headers: { cookie: adminCookie },
        })
      ).status,
    ).toBe(200);
  });

  it("enforces DataScope on Department mutations, blocks disabled-parent writes, and invalidates CUSTOM-Role snapshots on delete", async () => {
    const scopeEast = await createDept(rootDeptId, "权限隔离华东");
    const scopeEastChild = await createDept(scopeEast.id, "华东子组");
    const scopeWest = await createDept(rootDeptId, "权限隔离华西");
    const scopeWestChild = await createDept(scopeWest.id, "华西待删叶子");

    // 1. Create a DEPT_AND_CHILD operator anchored at scopeEast with all dept permissions
    const [deptAdminRole] = await db
      .insert(schema.sysRoles)
      .values({
        code: "east_dept_admin",
        name: "华东部门管理员",
        dataScope: DATA_SCOPES.DEPT_AND_CHILD,
      })
      .returning();
    const deptPerms = await db.select().from(schema.sysPermissions);
    const wantedCodes = new Set<string>([
      PERMISSIONS.SYSTEM_DEPT_LIST,
      PERMISSIONS.SYSTEM_DEPT_CREATE,
      PERMISSIONS.SYSTEM_DEPT_UPDATE,
      PERMISSIONS.SYSTEM_DEPT_DELETE,
    ]);
    await db
      .insert(schema.sysRolePermissions)
      .values(
        deptPerms
          .filter((p) => wantedCodes.has(p.code))
          .map((p) => ({ roleId: deptAdminRole!.id, permissionId: p.id })),
      );

    const eastDeptOp = await auth.api.createUser({
      body: {
        email: "eastdeptop@example.com",
        password: "Password123!",
        name: "East Dept Operator",
        data: { username: "eastdeptop", deptId: scopeEast.id },
      },
    });
    await db
      .insert(schema.sysUserRoles)
      .values({ userId: eastDeptOp.user.id, roleId: deptAdminRole!.id });

    const eastOpSignIn = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "198.51.100.12",
      },
      body: JSON.stringify({ username: "eastdeptop", password: "Password123!" }),
    });
    expect(eastOpSignIn.status).toBe(200);
    const eastOpCookie = extractCookieHeader(eastOpSignIn);

    // Out-of-scope mutations MUST be rejected with 403 (prevents external subtree hijacking!)
    expect(
      (
        await app.request("/api/departments", {
          method: "POST",
          headers: { cookie: eastOpCookie, "content-type": "application/json" },
          body: JSON.stringify({ parentId: scopeWest.id, name: "越权建华西子部门" }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/api/departments/${scopeWest.id}`, {
          method: "PATCH",
          headers: { cookie: eastOpCookie, "content-type": "application/json" },
          body: JSON.stringify({ name: "越权改华西" }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/api/departments/${scopeWest.id}/move`, {
          method: "POST",
          headers: { cookie: eastOpCookie, "content-type": "application/json" },
          body: JSON.stringify({ targetParentId: scopeEast.id }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/api/departments/${scopeWestChild.id}`, {
          method: "DELETE",
          headers: { cookie: eastOpCookie },
        })
      ).status,
    ).toBe(403);

    // In-scope mutations under scopeEast succeed
    const inScopeRes = await app.request("/api/departments", {
      method: "POST",
      headers: { cookie: eastOpCookie, "content-type": "application/json" },
      body: JSON.stringify({ parentId: scopeEastChild.id, name: "华东合规孙部门" }),
    });
    expect(inScopeRes.status).toBe(201);
    const inScopeDept = (await inScopeRes.json()) as DeptResponse;

    // 2. Disabled parent blocks create & move (400)
    expect(
      (
        await app.request(`/api/departments/${inScopeDept.id}`, {
          method: "PATCH",
          headers: { cookie: eastOpCookie, "content-type": "application/json" },
          body: JSON.stringify({ status: "disabled" }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request("/api/departments", {
          method: "POST",
          headers: { cookie: eastOpCookie, "content-type": "application/json" },
          body: JSON.stringify({ parentId: inScopeDept.id, name: "停用父级下新建" }),
        })
      ).status,
    ).toBe(400);

    // 3. Deleting a Department referenced by a CUSTOM Role invalidates affected Users' Redis snapshots
    const [customRole] = await db
      .insert(schema.sysRoles)
      .values({ code: "west_leaf_custom", name: "华西叶子自定义", dataScope: DATA_SCOPES.CUSTOM })
      .returning();
    await db
      .insert(schema.sysRoleDepartments)
      .values({ roleId: customRole!.id, deptId: scopeWestChild.id });

    const customUser = await auth.api.createUser({
      body: {
        email: "customholder@example.com",
        password: "Password123!",
        name: "Custom Holder",
        data: { username: "customholder", deptId: rootDeptId },
      },
    });
    await db
      .insert(schema.sysUserRoles)
      .values({ userId: customUser.user.id, roleId: customRole!.id });

    const beforeSnap = await authzService.getSnapshot(customUser.user.id);
    expect(beforeSnap.dataScopes[0]?.customDeptIds).toEqual([scopeWestChild.id]);
    expect(await redis.get(authzSnapshotKey(customUser.user.id))).toBeTruthy();

    expect(
      (
        await app.request(`/api/departments/${scopeWestChild.id}`, {
          method: "DELETE",
          headers: { cookie: adminCookie },
        })
      ).status,
    ).toBe(200);

    // Redis snapshot was purged immediately and refreshed snapshot drops the deleted dept
    expect(await redis.get(authzSnapshotKey(customUser.user.id))).toBeNull();
    const afterSnap = await authzService.getSnapshot(customUser.user.id);
    expect(afterSnap.dataScopes[0]?.customDeptIds).toEqual([]);
  });
});
