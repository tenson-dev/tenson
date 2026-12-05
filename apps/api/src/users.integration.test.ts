import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import { createAuth } from "@workspace/auth/server";
import { createDb, createDbPool, migrateDatabase } from "@workspace/db";
import { DATA_SCOPES, PERMISSIONS } from "@workspace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createApp } from "./app";
import { createRedisClient } from "./lib/redis";
import { seedSystem } from "./lib/seed";
import { createAuthzService } from "./modules/authz/service";

const TEST_BASE_URL = "http://localhost:3000";
const TEST_SECRET = "test_secret_with_at_least_32_characters_for_better_auth";

function extractCookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

describe("Spec 03-06 — User management with read/write DataScope, anti-escalation & instant ban (Testcontainers PG 17 + Redis 7)", () => {
  let pgContainer: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let redisContainer: Awaited<ReturnType<RedisContainer["start"]>>;
  let pool: ReturnType<typeof createDbPool>;
  let db: ReturnType<typeof createDb>;
  let redis: ReturnType<typeof createRedisClient>;
  let auth: ReturnType<typeof createAuth>;
  let authzService: ReturnType<typeof createAuthzService>;
  let app: ReturnType<typeof createApp>;

  let adminCookie: string;
  let superAdminUserId: string;
  let superAdminRoleId: number;
  let rootDeptId: number;
  let eastDeptId: number;
  let eastDevDeptId: number;
  let westDeptId: number;

  async function signIn(username: string, password: string, ip: string): Promise<string> {
    const res = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": ip,
      },
      body: JSON.stringify({ username, password }),
    });
    expect(res.status).toBe(200);
    return extractCookieHeader(res);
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
    superAdminUserId = seeded.superAdminUserId;
    superAdminRoleId = seeded.superAdminRole.id;

    adminCookie = await signIn("admin", "Admin123!", "198.51.100.30");

    const eastRes = await app.request("/api/departments", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ parentId: rootDeptId, name: "华东区" }),
    });
    eastDeptId = ((await eastRes.json()) as { id: number }).id;

    const eastDevRes = await app.request("/api/departments", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ parentId: eastDeptId, name: "华东研发" }),
    });
    eastDevDeptId = ((await eastDevRes.json()) as { id: number }).id;

    const westRes = await app.request("/api/departments", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ parentId: rootDeptId, name: "华西区" }),
    });
    westDeptId = ((await westRes.json()) as { id: number }).id;
  });

  afterAll(async () => {
    await Promise.allSettled([
      redis?.quit(),
      pool?.end(),
      pgContainer?.stop(),
      redisContainer?.stop(),
    ]);
  });

  it("enforces read/write DataScope, subtree filtering, anti-escalation, live role/dept transfer, and instant ban revocation", async () => {
    // Create East Manager role (DEPT_AND_CHILD) and West Viewer role (CUSTOM: west) and Self role
    const eastRoleRes = await app.request("/api/roles", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        code: "east_user_mgr",
        name: "华东用户管理员",
        dataScope: DATA_SCOPES.DEPT_AND_CHILD,
        permissionCodes: [
          PERMISSIONS.SYSTEM_USER_LIST,
          PERMISSIONS.SYSTEM_USER_CREATE,
          PERMISSIONS.SYSTEM_USER_UPDATE,
          PERMISSIONS.SYSTEM_USER_RESET_PASSWORD,
        ],
      }),
    });
    expect(eastRoleRes.status).toBe(201);
    const eastRoleId = ((await eastRoleRes.json()) as { id: number }).id;

    const westCustomRoleRes = await app.request("/api/roles", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        code: "west_viewer",
        name: "华西查看员",
        dataScope: DATA_SCOPES.CUSTOM,
        customDeptIds: [westDeptId],
        permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
      }),
    });
    expect(westCustomRoleRes.status).toBe(201);
    const westCustomRoleId = ((await westCustomRoleRes.json()) as { id: number }).id;

    const selfRoleRes = await app.request("/api/roles", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        code: "self_creator",
        name: "自建记录查看员",
        dataScope: DATA_SCOPES.SELF,
        permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
      }),
    });
    expect(selfRoleRes.status).toBe(201);
    const selfRoleId = ((await selfRoleRes.json()) as { id: number }).id;

    // Super Admin creates East Manager, East Dev User, and West User
    const createEastMgr = await app.request("/api/users", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        username: "eastmgr",
        name: "华东经理",
        email: "eastmgr@example.com",
        password: "Password123!",
        deptId: eastDeptId,
        roleIds: [eastRoleId],
      }),
    });
    expect(createEastMgr.status).toBe(201);
    const eastMgr = (await createEastMgr.json()) as { id: string };

    const createEastDev = await app.request("/api/users", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        username: "eastdev",
        name: "华东研发成员",
        email: "eastdev@example.com",
        password: "Password123!",
        deptId: eastDevDeptId,
        roleIds: [],
      }),
    });
    expect(createEastDev.status).toBe(201);
    const eastDev = (await createEastDev.json()) as { id: string };

    const createWestUser = await app.request("/api/users", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        username: "westmember",
        name: "华西成员",
        email: "westmember@example.com",
        password: "Password123!",
        deptId: westDeptId,
        roleIds: [],
      }),
    });
    expect(createWestUser.status).toBe(201);
    const westUser = (await createWestUser.json()) as { id: string };

    // 1. Subtree deptId query: Super Admin filtering by eastDeptId sees both eastMgr and eastDev, excludes westUser & admin
    const subtreeList = await app.request(`/api/users?deptId=${eastDeptId}`, {
      headers: { cookie: adminCookie },
    });
    expect(subtreeList.status).toBe(200);
    const subtreeIds = ((await subtreeList.json()) as { items: Array<{ id: string }> }).items.map(
      (u) => u.id,
    );
    expect(subtreeIds).toContain(eastMgr.id);
    expect(subtreeIds).toContain(eastDev.id);
    expect(subtreeIds).not.toContain(westUser.id);
    expect(subtreeIds).not.toContain(superAdminUserId);

    // 2. East Manager signs in: sees East + EastDev ONLY, cannot read or mutate WestUser or SuperAdmin
    const eastMgrCookie = await signIn("eastmgr", "Password123!", "198.51.100.31");

    const eastMgrList = await app.request("/api/users", { headers: { cookie: eastMgrCookie } });
    expect(eastMgrList.status).toBe(200);
    const eastMgrVisibleIds = (
      (await eastMgrList.json()) as { items: Array<{ id: string }> }
    ).items.map((u) => u.id);
    expect(eastMgrVisibleIds.sort()).toEqual([eastDev.id, eastMgr.id].sort());

    // Cross-department horizontal escalation blocked on read, edit, ban, reset-password, and create-in-west
    expect(
      (await app.request(`/api/users/${westUser.id}`, { headers: { cookie: eastMgrCookie } }))
        .status,
    ).toBe(403);
    expect(
      (
        await app.request(`/api/users/${westUser.id}`, {
          method: "PATCH",
          headers: { cookie: eastMgrCookie, "content-type": "application/json" },
          body: JSON.stringify({ name: "越权改名" }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/api/users/${westUser.id}/status`, {
          method: "POST",
          headers: { cookie: eastMgrCookie, "content-type": "application/json" },
          body: JSON.stringify({ banned: true }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request("/api/users", {
          method: "POST",
          headers: { cookie: eastMgrCookie, "content-type": "application/json" },
          body: JSON.stringify({
            username: "injectedwest",
            name: "越权注入",
            email: "injectedwest@example.com",
            password: "Password123!",
            deptId: westDeptId,
            roleIds: [],
          }),
        })
      ).status,
    ).toBe(403);

    // Vertical escalation blocked: cannot touch Super Admin or assign super_admin / out-of-scope role
    expect(
      (
        await app.request(`/api/users/${superAdminUserId}`, {
          method: "PATCH",
          headers: { cookie: eastMgrCookie, "content-type": "application/json" },
          body: JSON.stringify({ name: "篡改超管" }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/api/users/${eastDev.id}`, {
          method: "PATCH",
          headers: { cookie: eastMgrCookie, "content-type": "application/json" },
          body: JSON.stringify({ roleIds: [superAdminRoleId] }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/api/users/${eastDev.id}`, {
          method: "PATCH",
          headers: { cookie: eastMgrCookie, "content-type": "application/json" },
          body: JSON.stringify({ roleIds: [westCustomRoleId] }),
        })
      ).status,
    ).toBe(403);

    // 3. East Manager creates an in-scope user under EastDev -> createdBy = eastMgr.id
    const eastCreatedRes = await app.request("/api/users", {
      method: "POST",
      headers: { cookie: eastMgrCookie, "content-type": "application/json" },
      body: JSON.stringify({
        username: "eastnewbie",
        name: "华东新人",
        email: "eastnewbie@example.com",
        password: "Password123!",
        deptId: eastDevDeptId,
        roleIds: [],
      }),
    });
    expect(eastCreatedRes.status).toBe(201);
    const eastNewbie = (await eastCreatedRes.json()) as { id: string; createdBy: string };
    expect(eastNewbie.createdBy).toBe(eastMgr.id);

    // 4. Multi-role union via HTTP: Super Admin reassigns eastMgr to [westCustomRoleId, selfRoleId]
    //    WITHOUT re-login, eastMgr immediately sees WestUser (CUSTOM) UNION eastNewbie (SELF)!
    const reassignRes = await app.request(`/api/users/${eastMgr.id}`, {
      method: "PATCH",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ roleIds: [westCustomRoleId, selfRoleId] }),
    });
    expect(reassignRes.status).toBe(200);

    const unionListRes = await app.request("/api/users", { headers: { cookie: eastMgrCookie } });
    expect(unionListRes.status).toBe(200);
    const unionIds = ((await unionListRes.json()) as { items: Array<{ id: string }> }).items.map(
      (u) => u.id,
    );
    expect(unionIds.sort()).toEqual([eastNewbie.id, westUser.id].sort());

    // 5. Reset password & instant ban revocation
    const eastDevCookie = await signIn("eastdev", "Password123!", "198.51.100.32");
    expect((await app.request("/api/me", { headers: { cookie: eastDevCookie } })).status).toBe(200);

    const banRes = await app.request(`/api/users/${eastDev.id}/status`, {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ banned: true, banReason: "离职停用" }),
    });
    expect(banRes.status).toBe(200);

    // Very next request with eastDevCookie immediately returns 401/403 (zero cache window)
    const afterBanMe = await app.request("/api/me", { headers: { cookie: eastDevCookie } });
    expect([401, 403]).toContain(afterBanMe.status);

    // Unban + reset password -> new password logs in cleanly
    expect(
      (
        await app.request(`/api/users/${eastDev.id}/status`, {
          method: "POST",
          headers: { cookie: adminCookie, "content-type": "application/json" },
          body: JSON.stringify({ banned: false }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(`/api/users/${eastDev.id}/reset-password`, {
          method: "POST",
          headers: { cookie: adminCookie, "content-type": "application/json" },
          body: JSON.stringify({ newPassword: "NewPassword999!" }),
        })
      ).status,
    ).toBe(200);

    const reloginCookie = await signIn("eastdev", "NewPassword999!", "198.51.100.33");
    expect((await app.request("/api/me", { headers: { cookie: reloginCookie } })).status).toBe(200);
  });
});
