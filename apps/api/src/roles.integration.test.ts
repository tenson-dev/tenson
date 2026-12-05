import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import { createAuth } from "@workspace/auth/server";
import { createDb, createDbPool, migrateDatabase, schema } from "@workspace/db";
import {
  DATA_SCOPES,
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
import { createAuthzService } from "./modules/authz/service";

const TEST_BASE_URL = "http://localhost:3000";
const TEST_SECRET = "test_secret_with_at_least_32_characters_for_better_auth";

function extractCookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

describe("Spec 03-05 — Role CRUD, live permission updates, anti-escalation & delete guards (Testcontainers PG 17 + Redis 7)", () => {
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
  let superAdminRoleId: number;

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
    superAdminRoleId = seeded.superAdminRole.id;

    const signIn = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "198.51.100.20",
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

  it("exposes permission catalog and updates bound Users' live permissions immediately without ending Sessions", async () => {
    const permsRes = await app.request("/api/permissions", { headers: { cookie: adminCookie } });
    expect(permsRes.status).toBe(200);
    const permsData = (await permsRes.json()) as { items: Array<{ code: string }> };
    expect(permsData.items).toHaveLength(PERMISSION_CATALOG.length);

    // Create a custom role with ONLY system:dept:list
    const createRes = await app.request("/api/roles", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        code: "dept_operator",
        name: "部门专员",
        dataScope: DATA_SCOPES.CUSTOM,
        permissionCodes: [PERMISSIONS.SYSTEM_DEPT_LIST],
        customDeptIds: [rootDeptId],
      }),
    });
    expect(createRes.status).toBe(201);
    const createdRole = (await createRes.json()) as {
      id: number;
      permissionCodes: string[];
      customDeptIds: number[];
    };
    expect(createdRole.permissionCodes).toEqual([PERMISSIONS.SYSTEM_DEPT_LIST]);
    expect(createdRole.customDeptIds).toEqual([rootDeptId]);

    // Bind a regular user to this role and sign in
    const regularUser = await auth.api.createUser({
      body: {
        email: "deptop@example.com",
        password: "Password123!",
        name: "Dept Operator",
        data: { username: "deptop", deptId: rootDeptId },
      },
    });
    await db.insert(schema.sysUserRoles).values({
      userId: regularUser.user.id,
      roleId: createdRole.id,
    });

    const userSignIn = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "198.51.100.21",
      },
      body: JSON.stringify({ username: "deptop", password: "Password123!" }),
    });
    expect(userSignIn.status).toBe(200);
    const userCookie = extractCookieHeader(userSignIn);

    // Before role update: can list departments (200), CANNOT create department (403)
    expect(
      (await app.request("/api/departments", { headers: { cookie: userCookie } })).status,
    ).toBe(200);
    expect(
      (
        await app.request("/api/departments", {
          method: "POST",
          headers: { cookie: userCookie, "content-type": "application/json" },
          body: JSON.stringify({ parentId: rootDeptId, name: "未授权部门" }),
        })
      ).status,
    ).toBe(403);

    // Super Admin adds system:dept:create and DEPT_AND_CHILD to role -> bound User gets 201 immediately WITHOUT re-login!
    const patchRes = await app.request(`/api/roles/${createdRole.id}`, {
      method: "PATCH",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        dataScope: DATA_SCOPES.DEPT_AND_CHILD,
        permissionCodes: [PERMISSIONS.SYSTEM_DEPT_LIST, PERMISSIONS.SYSTEM_DEPT_CREATE],
      }),
    });
    expect(patchRes.status).toBe(200);

    const allowedCreate = await app.request("/api/departments", {
      method: "POST",
      headers: { cookie: userCookie, "content-type": "application/json" },
      body: JSON.stringify({ parentId: rootDeptId, name: "实时生效部门" }),
    });
    expect(allowedCreate.status).toBe(201);
    expect((await app.request("/api/me", { headers: { cookie: userCookie } })).status).toBe(200);

    // Super Admin disables the role -> bound User immediately drops to 403 while Session stays alive
    const disableRes = await app.request(`/api/roles/${createdRole.id}`, {
      method: "PATCH",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ status: "disabled" }),
    });
    expect(disableRes.status).toBe(200);

    expect(
      (await app.request("/api/departments", { headers: { cookie: userCookie } })).status,
    ).toBe(403);
    expect((await app.request("/api/me", { headers: { cookie: userCookie } })).status).toBe(200);

    // Deleting a role still assigned to regularUser is blocked (409)
    const delAssigned = await app.request(`/api/roles/${createdRole.id}`, {
      method: "DELETE",
      headers: { cookie: adminCookie },
    });
    expect(delAssigned.status).toBe(409);
    expect(errorResponseSchema.parse(await delAssigned.json()).code).toBe(ERROR_CODES.CONFLICT);

    // After unbinding the user, deleting the role succeeds (200)
    await db
      .delete(schema.sysUserRoles)
      .where(
        and(
          eq(schema.sysUserRoles.userId, regularUser.user.id),
          eq(schema.sysUserRoles.roleId, createdRole.id),
        ),
      );
    const delUnassigned = await app.request(`/api/roles/${createdRole.id}`, {
      method: "DELETE",
      headers: { cookie: adminCookie },
    });
    expect(delUnassigned.status).toBe(200);
  });

  it("blocks non-Super-Admin privilege escalation and protects built-in super_admin Role", async () => {
    // Protecting super_admin role from update/delete even by Super Admin
    expect(
      (
        await app.request(`/api/roles/${superAdminRoleId}`, {
          method: "PATCH",
          headers: { cookie: adminCookie, "content-type": "application/json" },
          body: JSON.stringify({ name: "篡改超管" }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await app.request(`/api/roles/${superAdminRoleId}`, {
          method: "DELETE",
          headers: { cookie: adminCookie },
        })
      ).status,
    ).toBe(403);

    // Create a limited Role Manager (DEPT scope, only role:list/create/update + user:list)
    const limitedRoleRes = await app.request("/api/roles", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({
        code: "junior_role_mgr",
        name: "初级角色管理员",
        dataScope: DATA_SCOPES.DEPT,
        permissionCodes: [
          PERMISSIONS.SYSTEM_ROLE_LIST,
          PERMISSIONS.SYSTEM_ROLE_CREATE,
          PERMISSIONS.SYSTEM_ROLE_UPDATE,
          PERMISSIONS.SYSTEM_USER_LIST,
        ],
      }),
    });
    expect(limitedRoleRes.status).toBe(201);
    const limitedRole = (await limitedRoleRes.json()) as { id: number };

    const juniorUser = await auth.api.createUser({
      body: {
        email: "junior@example.com",
        password: "Password123!",
        name: "Junior Manager",
        data: { username: "junior", deptId: rootDeptId },
      },
    });
    await db.insert(schema.sysUserRoles).values({
      userId: juniorUser.user.id,
      roleId: limitedRole.id,
    });

    const juniorSignIn = await app.request("/api/auth/sign-in/username", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: TEST_BASE_URL,
        "x-forwarded-for": "198.51.100.22",
      },
      body: JSON.stringify({ username: "junior", password: "Password123!" }),
    });
    expect(juniorSignIn.status).toBe(200);
    const juniorCookie = extractCookieHeader(juniorSignIn);

    // Escalation 1: attempting to grant unheld permission system:user:delete -> 403
    const permEscalation = await app.request("/api/roles", {
      method: "POST",
      headers: { cookie: juniorCookie, "content-type": "application/json" },
      body: JSON.stringify({
        code: "escalated_perm",
        name: "越权角色",
        dataScope: DATA_SCOPES.DEPT,
        permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_DELETE],
      }),
    });
    expect(permEscalation.status).toBe(403);

    // Escalation 2: attempting to grant broader Data Scope ALL -> 403
    const scopeEscalation = await app.request("/api/roles", {
      method: "POST",
      headers: { cookie: juniorCookie, "content-type": "application/json" },
      body: JSON.stringify({
        code: "escalated_scope",
        name: "越权数据范围角色",
        dataScope: DATA_SCOPES.ALL,
        permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
      }),
    });
    expect(scopeEscalation.status).toBe(403);

    // Valid subset role creation succeeds -> 201
    const validSubset = await app.request("/api/roles", {
      method: "POST",
      headers: { cookie: juniorCookie, "content-type": "application/json" },
      body: JSON.stringify({
        code: "valid_subset_role",
        name: "合规子集角色",
        dataScope: DATA_SCOPES.SELF,
        permissionCodes: [PERMISSIONS.SYSTEM_USER_LIST],
      }),
    });
    expect(validSubset.status).toBe(201);
  });
});
