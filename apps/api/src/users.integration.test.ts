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

function applySetCookies(jar: Map<string, string>, setCookies: string[]): void {
  for (const raw of setCookies) {
    const parts = raw.split(";").map((part) => part.trim());
    const [pair, ...attrs] = parts;
    if (!pair) continue;
    const eqIndex = pair.indexOf("=");
    if (eqIndex <= 0) continue;
    const name = pair.slice(0, eqIndex);
    const value = pair.slice(eqIndex + 1);
    const isExpired = value === "" || attrs.some((attr) => attr.toLowerCase() === "max-age=0");
    if (isExpired) {
      jar.delete(name);
    } else {
      jar.set(name, value);
    }
  }
}

function extractCookieHeader(response: Response): string {
  const jar = new Map<string, string>();
  applySetCookies(jar, response.headers.getSetCookie());
  return Array.from(jar.entries())
    .map(([name, value]) => `${name}=${value}`)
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
        await app.request(`/api/users/${westUser.id}/reset-password`, {
          method: "POST",
          headers: { cookie: eastMgrCookie, "content-type": "application/json" },
          body: JSON.stringify({ newPassword: "HijackedPassword1!" }),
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

    // 6. Live Department transfer (调岗) refreshes Authorization Snapshot & DEPT Data Scope without re-login
    const deptOnlyRoleRes = await app.request("/api/roles", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        code: "dept_only_viewer",
        name: "本部门查看员",
        dataScope: DATA_SCOPES.DEPT,
        permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
      }),
    });
    expect(deptOnlyRoleRes.status).toBe(201);
    const deptOnlyRoleId = ((await deptOnlyRoleRes.json()) as { id: number }).id;

    expect(
      (
        await app.request(`/api/users/${eastDev.id}`, {
          method: "PATCH",
          headers: { cookie: adminCookie, "content-type": "application/json" },
          body: JSON.stringify({ roleIds: [deptOnlyRoleId] }),
        })
      ).status,
    ).toBe(200);

    const beforeTransferAuthz = (await (
      await app.request("/api/authz/me", { headers: { cookie: reloginCookie } })
    ).json()) as { deptId: number };
    expect(beforeTransferAuthz.deptId).toBe(eastDevDeptId);

    // Transfer eastDev from eastDevDeptId to westDeptId -> without re-login, eastDev now sees westUser!
    expect(
      (
        await app.request(`/api/users/${eastDev.id}`, {
          method: "PATCH",
          headers: { cookie: adminCookie, "content-type": "application/json" },
          body: JSON.stringify({ deptId: westDeptId }),
        })
      ).status,
    ).toBe(200);

    const afterTransferAuthz = (await (
      await app.request("/api/authz/me", { headers: { cookie: reloginCookie } })
    ).json()) as { deptId: number };
    expect(afterTransferAuthz.deptId).toBe(westDeptId);

    const afterTransferUsers = (await (
      await app.request("/api/users", { headers: { cookie: reloginCookie } })
    ).json()) as { items: Array<{ id: string }> };
    expect(afterTransferUsers.items.map((u) => u.id)).toContain(westUser.id);
    expect(afterTransferUsers.items.map((u) => u.id)).not.toContain(eastNewbie.id);
  });

  it("blocks target-authority escalation, subtree-anchor escalation, Super Admin mutation by ALL-scoped non-Super-Admin, nested impersonation, and supports scoped DELETE", async () => {
    // Role with ALL DataScope + all user permissions (NOT super_admin)
    const allUserAdminRoleRes = await app.request("/api/roles", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        code: "global_user_admin",
        name: "全局用户管理员",
        dataScope: DATA_SCOPES.ALL,
        permissionCodes: [
          PERMISSIONS.SYSTEM_USER_LIST,
          PERMISSIONS.SYSTEM_USER_CREATE,
          PERMISSIONS.SYSTEM_USER_UPDATE,
          PERMISSIONS.SYSTEM_USER_DELETE,
          PERMISSIONS.SYSTEM_USER_RESET_PASSWORD,
          PERMISSIONS.SYSTEM_USER_IMPERSONATE,
        ],
      }),
    });
    expect(allUserAdminRoleRes.status).toBe(201);
    const allUserAdminRoleId = ((await allUserAdminRoleRes.json()) as { id: number }).id;

    // Role with DEPT DataScope + full user ops (co-located in East)
    const eastDeptOpsRoleRes = await app.request("/api/roles", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        code: "east_dept_ops",
        name: "华东本部门运营",
        dataScope: DATA_SCOPES.DEPT,
        permissionCodes: [
          PERMISSIONS.SYSTEM_USER_LIST,
          PERMISSIONS.SYSTEM_USER_CREATE,
          PERMISSIONS.SYSTEM_USER_UPDATE,
          PERMISSIONS.SYSTEM_USER_DELETE,
          PERMISSIONS.SYSTEM_USER_RESET_PASSWORD,
          PERMISSIONS.SYSTEM_USER_IMPERSONATE,
        ],
      }),
    });
    expect(eastDeptOpsRoleRes.status).toBe(201);
    const eastDeptOpsRoleId = ((await eastDeptOpsRoleRes.json()) as { id: number }).id;

    // Create co-located globalAdmin in East + eastOps in East + plainEastUser in East
    const globalAdmin = (await (
      await app.request("/api/users", {
        method: "POST",
        headers: { cookie: adminCookie, "content-type": "application/json" },
        body: JSON.stringify({
          username: "globaladmin",
          name: "全局非超管",
          email: "globaladmin@example.com",
          password: "Password123!",
          deptId: eastDeptId,
          roleIds: [allUserAdminRoleId],
        }),
      })
    ).json()) as { id: string };

    const eastOps = (await (
      await app.request("/api/users", {
        method: "POST",
        headers: { cookie: adminCookie, "content-type": "application/json" },
        body: JSON.stringify({
          username: "eastops",
          name: "华东部门操作员",
          email: "eastops@example.com",
          password: "Password123!",
          deptId: eastDeptId,
          roleIds: [eastDeptOpsRoleId],
        }),
      })
    ).json()) as { id: string };

    const eastVictim = (await (
      await app.request("/api/users", {
        method: "POST",
        headers: { cookie: adminCookie, "content-type": "application/json" },
        body: JSON.stringify({
          username: "eastplain",
          name: "华东普通成员",
          email: "eastplain@example.com",
          password: "Password123!",
          deptId: eastDeptId,
          roleIds: [],
        }),
      })
    ).json()) as { id: string };

    const globalAdminCookie = await signIn("globaladmin", "Password123!", "198.51.100.34");
    const eastOpsCookie = await signIn("eastops", "Password123!", "198.51.100.35");

    // 1. Co-located target-authority protection (Blocker #1):
    //    eastOps (DEPT scope) shares eastDeptId with globalAdmin (ALL scope) -> ALL mutations MUST 403!
    expect(
      (
        await app.request(`/api/users/${globalAdmin.id}`, {
          method: "PATCH",
          headers: { cookie: eastOpsCookie, "content-type": "application/json" },
          body: JSON.stringify({ name: "越权篡改上级" }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/api/users/${globalAdmin.id}/reset-password`, {
          method: "POST",
          headers: { cookie: eastOpsCookie, "content-type": "application/json" },
          body: JSON.stringify({ newPassword: "HijackedPassword2!" }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/api/users/${globalAdmin.id}/impersonate`, {
          method: "POST",
          headers: { cookie: eastOpsCookie },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/api/users/${globalAdmin.id}`, {
          method: "DELETE",
          headers: { cookie: eastOpsCookie },
        })
      ).status,
    ).toBe(403);

    // 2. ALL-scoped non-Super-Admin CAN see Super Admin in scope, yet MUST be blocked from mutating/impersonating/deleting Super Admin
    expect(
      (
        await app.request(`/api/users/${superAdminUserId}`, {
          headers: { cookie: globalAdminCookie },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request(`/api/users/${superAdminUserId}`, {
          method: "PATCH",
          headers: { cookie: globalAdminCookie, "content-type": "application/json" },
          body: JSON.stringify({ name: "越权改超管" }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/api/users/${superAdminUserId}/impersonate`, {
          method: "POST",
          headers: { cookie: globalAdminCookie },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/api/users/${superAdminUserId}`, {
          method: "DELETE",
          headers: { cookie: globalAdminCookie },
        })
      ).status,
    ).toBe(403);

    // Even Super Admin cannot impersonate Super Admin (self -> 400; another super_admin -> 403)
    expect(
      (
        await app.request(`/api/users/${superAdminUserId}/impersonate`, {
          method: "POST",
          headers: { cookie: adminCookie },
        })
      ).status,
    ).toBe(400);

    // 3. Subtree-anchor escalation (Blocker #3):
    //    Operator at eastDev with DEPT_AND_CHILD + CUSTOM([root]) MUST NOT assign DEPT_AND_CHILD to a user in root
    const subtreeRoleRes = await app.request("/api/roles", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        code: "subtree_mgr_role",
        name: "子树管理角色",
        dataScope: DATA_SCOPES.DEPT_AND_CHILD,
        permissionCodes: [
          PERMISSIONS.SYSTEM_USER_LIST,
          PERMISSIONS.SYSTEM_USER_CREATE,
          PERMISSIONS.SYSTEM_USER_UPDATE,
        ],
      }),
    });
    const subtreeRoleId = ((await subtreeRoleRes.json()) as { id: number }).id;

    const rootCustomRoleRes = await app.request("/api/roles", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        code: "root_node_only",
        name: "总部单节点",
        dataScope: DATA_SCOPES.CUSTOM,
        customDeptIds: [rootDeptId],
        permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
      }),
    });
    const rootCustomRoleId = ((await rootCustomRoleRes.json()) as { id: number }).id;

    await app.request("/api/users", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        username: "leafcombo",
        name: "叶子组合管理员",
        email: "leafcombo@example.com",
        password: "Password123!",
        deptId: eastDevDeptId,
        roleIds: [subtreeRoleId, rootCustomRoleId],
      }),
    });
    const leafComboCookie = await signIn("leafcombo", "Password123!", "198.51.100.36");

    // Blocked on create in root with DEPT_AND_CHILD role
    expect(
      (
        await app.request("/api/users", {
          method: "POST",
          headers: { cookie: leafComboCookie, "content-type": "application/json" },
          body: JSON.stringify({
            username: "escalatedroot",
            name: "提权总部用户",
            email: "escalatedroot@example.com",
            password: "Password123!",
            deptId: rootDeptId,
            roleIds: [subtreeRoleId],
          }),
        })
      ).status,
    ).toBe(403);

    // Allowed on create in eastDev with DEPT_AND_CHILD role, then BLOCKED on dept transfer into root!
    const safeSubRes = await app.request("/api/users", {
      method: "POST",
      headers: { cookie: leafComboCookie, "content-type": "application/json" },
      body: JSON.stringify({
        username: "safesub",
        name: "合规叶子用户",
        email: "safesub@example.com",
        password: "Password123!",
        deptId: eastDevDeptId,
        roleIds: [subtreeRoleId],
      }),
    });
    expect(safeSubRes.status).toBe(201);
    const safeSub = (await safeSubRes.json()) as { id: string };

    expect(
      (
        await app.request(`/api/users/${safeSub.id}`, {
          method: "PATCH",
          headers: { cookie: leafComboCookie, "content-type": "application/json" },
          body: JSON.stringify({ deptId: rootDeptId }),
        })
      ).status,
    ).toBe(403);

    // 4. Impersonation + nested impersonation rejection (Major #6)
    const impRes = await app.request(`/api/users/${eastOps.id}/impersonate`, {
      method: "POST",
      headers: { cookie: globalAdminCookie },
    });
    expect(impRes.status).toBe(200);
    const impCookie = extractCookieHeader(impRes);
    const impPayload = (await impRes.json()) as { userId: string; impersonatedBy: string | null };
    expect(impPayload.userId).toBe(eastOps.id);
    expect(impPayload.impersonatedBy).toBe(globalAdmin.id);

    const impMeRes = await app.request("/api/me", { headers: { cookie: impCookie } });
    expect(impMeRes.status).toBe(200);
    expect(((await impMeRes.json()) as { impersonatedBy: string | null }).impersonatedBy).toBe(
      globalAdmin.id,
    );

    // While impersonating eastOps (who has system:user:impersonate), nested impersonation MUST 403!
    expect(
      (
        await app.request(`/api/users/${eastVictim.id}/impersonate`, {
          method: "POST",
          headers: { cookie: impCookie },
        })
      ).status,
    ).toBe(403);

    // 5. Disabled department rejects user creation (400)
    const disabledDeptRes = await app.request("/api/departments", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ parentId: rootDeptId, name: "停用部门", status: "disabled" }),
    });
    const disabledDeptId = ((await disabledDeptRes.json()) as { id: number }).id;
    expect(
      (
        await app.request("/api/users", {
          method: "POST",
          headers: { cookie: adminCookie, "content-type": "application/json" },
          body: JSON.stringify({
            username: "disableddeptuser",
            name: "停用部门用户",
            email: "disableddeptuser@example.com",
            password: "Password123!",
            deptId: disabledDeptId,
            roleIds: [],
          }),
        })
      ).status,
    ).toBe(400);

    // 6. Scoped DELETE /api/users/{id}: self-delete 400, valid in-scope delete 200 + immediate session revocation
    expect(
      (
        await app.request(`/api/users/${eastOps.id}`, {
          method: "DELETE",
          headers: { cookie: eastOpsCookie },
        })
      ).status,
    ).toBe(400);

    const victimCookie = await signIn("eastplain", "Password123!", "198.51.100.37");
    expect((await app.request("/api/me", { headers: { cookie: victimCookie } })).status).toBe(200);

    const deleteVictimRes = await app.request(`/api/users/${eastVictim.id}`, {
      method: "DELETE",
      headers: { cookie: eastOpsCookie },
    });
    expect(deleteVictimRes.status).toBe(200);
    expect(await deleteVictimRes.json()).toEqual({ deleted: true, id: eastVictim.id });

    // Deleted user's active session is immediately rejected (401)
    expect((await app.request("/api/me", { headers: { cookie: victimCookie } })).status).toBe(401);
  });
});
