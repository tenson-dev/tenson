import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import {
  type AuthzSnapshot,
  DATA_SCOPES,
  PERMISSIONS,
  SUPER_ADMIN_ROLE_CODE,
} from "@workspace/shared";
import { and, eq } from "drizzle-orm";
import Redis from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createDb, createDbPool, type Database } from "./client";
import {
  assertCanGovernTargetUser,
  assertCanMutateTargetUser,
  assertDataScopeWithinActorScope,
  assertNotSuperAdminRole,
  assertPermissionsWithinActorScope,
  AuthorizationGuardError,
  buildDataScopeFilter,
  isDeptInDataScope,
  isSubtreeInDataScope,
  withDataScope,
} from "./data-scope";
import { migrateDatabase } from "./migrate";
import * as schema from "./schema/index";
import { seedRbacCore } from "./seed";

interface DeptFixture {
  id: number;
  path: string;
}

describe("Spec 03-02 — Five-level Data Scope & Anti-Escalation Security Gate (Testcontainers PG 17 ltree + Redis 7)", () => {
  let pgContainer: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let redisContainer: Awaited<ReturnType<RedisContainer["start"]>>;
  let pool: ReturnType<typeof createDbPool>;
  let db: Database;
  let redis: Redis;

  let root: DeptFixture;
  let east: DeptFixture;
  let eastDev: DeptFixture;
  let eastDevFe: DeptFixture;
  let eastSales: DeptFixture;
  let west: DeptFixture;
  let westOps: DeptFixture;

  const userCols = {
    deptId: schema.sysUsers.deptId,
    createdBy: schema.sysUsers.createdBy,
  };

  async function insertDept(
    parent: DeptFixture,
    name: string,
    sortOrder: number,
  ): Promise<DeptFixture> {
    const [inserted] = await db
      .insert(schema.sysDepartments)
      .values({ parentId: parent.id, name, path: "0", sortOrder, status: "active" })
      .returning();
    const path = `${parent.path}.${inserted!.id}`;
    await db
      .update(schema.sysDepartments)
      .set({ path })
      .where(eq(schema.sysDepartments.id, inserted!.id));
    return { id: inserted!.id, path };
  }

  async function insertUser(id: string, deptId: number | null, createdBy: string | null) {
    await db.insert(schema.sysUsers).values({
      id,
      name: `User ${id}`,
      email: `${id}@example.com`,
      username: id,
      passwordHash: "unused-test-password-hash",
      deptId,
      createdBy,
    });
  }

  async function queryVisibleUserIds(authz: AuthzSnapshot): Promise<string[]> {
    const filter = buildDataScopeFilter(userCols, authz);
    const rows = await db.select({ id: schema.sysUsers.id }).from(schema.sysUsers).where(filter);
    return rows.map((row) => row.id).sort();
  }

  function makeSnapshot(overrides: Partial<AuthzSnapshot> & { userId: string }): AuthzSnapshot {
    return {
      deptId: null,
      deptPath: null,
      deptName: null,
      isSuperAdmin: false,
      roleIds: [],
      roleCodes: [],
      permissions: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_UPDATE],
      dataScopes: [],
      ...overrides,
    };
  }

  beforeAll(async () => {
    [pgContainer, redisContainer] = await Promise.all([
      new PostgreSqlContainer("postgres:17-alpine").start(),
      new RedisContainer("redis:7-alpine").start(),
    ]);

    pool = createDbPool(pgContainer.getConnectionUri());
    db = createDb(pool);
    await migrateDatabase(db);
    redis = new Redis(redisContainer.getConnectionUrl());

    const seeded = await seedRbacCore(db);
    root = { id: seeded.rootDepartment.id, path: seeded.rootDepartment.path };
    east = await insertDept(root, "华东区", 1);
    west = await insertDept(root, "华西区", 2);
    eastDev = await insertDept(east, "华东研发", 1);
    eastSales = await insertDept(east, "华东销售", 2);
    eastDevFe = await insertDept(eastDev, "华东前端组", 1);
    westOps = await insertDept(west, "华西运维", 1);

    // Seed Users across all 7 Departments with distinct creators
    await insertUser("u_root", root.id, null);
    await insertUser("u_east", east.id, "u_root");
    await insertUser("u_east_dev", eastDev.id, "u_east");
    await insertUser("u_east_fe", eastDevFe.id, "u_east_dev");
    await insertUser("u_east_sales", eastSales.id, "u_root");
    await insertUser("u_west", west.id, "u_root");
    await insertUser("u_west_ops", westOps.id, "u_west");
    // Extra record created by u_east inside westOps to verify SELF union works independently of dept
    await insertUser("u_created_by_east", westOps.id, "u_east");
  });

  afterAll(async () => {
    await Promise.allSettled([
      redis?.quit(),
      pool?.end(),
      pgContainer?.stop(),
      redisContainer?.stop(),
    ]);
  });

  it("confirms ltree GiST index exists on sys_departments.path", async () => {
    const idx = await pool.query<{ indexdef: string }>(
      `SELECT indexdef FROM pg_indexes WHERE tablename = 'sys_departments' AND indexname = 'sys_departments_path_gist_idx'`,
    );
    expect(idx.rows[0]?.indexdef.toLowerCase()).toContain("using gist");
  });

  it("enforces all five single-role Data Scopes accurately across multi-level ltree hierarchy", async () => {
    const allExpected = [
      "u_created_by_east",
      "u_east",
      "u_east_dev",
      "u_east_fe",
      "u_east_sales",
      "u_root",
      "u_west",
      "u_west_ops",
    ];

    // 1. Super Admin -> all records
    const superAdmin = makeSnapshot({ userId: "u_root", isSuperAdmin: true });
    expect(await queryVisibleUserIds(superAdmin)).toEqual(allExpected);

    // 2. ALL -> all records
    const allScope = makeSnapshot({
      userId: "u_east",
      deptId: east.id,
      deptPath: east.path,
      dataScopes: [
        { roleId: 1, roleCode: "global_mgr", dataScope: DATA_SCOPES.ALL, customDeptIds: [] },
      ],
    });
    expect(await queryVisibleUserIds(allScope)).toEqual(allExpected);

    // 3. DEPT -> only East (excludes children and siblings)
    const deptScope = makeSnapshot({
      userId: "u_east",
      deptId: east.id,
      deptPath: east.path,
      dataScopes: [
        { roleId: 2, roleCode: "dept_mgr", dataScope: DATA_SCOPES.DEPT, customDeptIds: [] },
      ],
    });
    expect(await queryVisibleUserIds(deptScope)).toEqual(["u_east"]);

    // 4. DEPT_AND_CHILD -> East + 2 levels of descendants (EastDev, EastDevFe, EastSales), strictly excluding Root & West subtree
    const subtreeScope = makeSnapshot({
      userId: "u_east",
      deptId: east.id,
      deptPath: east.path,
      dataScopes: [
        {
          roleId: 3,
          roleCode: "region_mgr",
          dataScope: DATA_SCOPES.DEPT_AND_CHILD,
          customDeptIds: [],
        },
      ],
    });
    expect(await queryVisibleUserIds(subtreeScope)).toEqual([
      "u_east",
      "u_east_dev",
      "u_east_fe",
      "u_east_sales",
    ]);

    // 5. CUSTOM -> exact selected departments only (EastDev + WestOps; does NOT implicitly include EastDevFe)
    const customScope = makeSnapshot({
      userId: "u_east",
      deptId: east.id,
      deptPath: east.path,
      dataScopes: [
        {
          roleId: 4,
          roleCode: "cross_dept",
          dataScope: DATA_SCOPES.CUSTOM,
          customDeptIds: [eastDev.id, westOps.id],
        },
      ],
    });
    expect(await queryVisibleUserIds(customScope)).toEqual([
      "u_created_by_east",
      "u_east_dev",
      "u_west_ops",
    ]);

    // 6. SELF -> only records with created_by = userId
    const selfScope = makeSnapshot({
      userId: "u_east",
      deptId: east.id,
      deptPath: east.path,
      dataScopes: [
        { roleId: 5, roleCode: "self_only", dataScope: DATA_SCOPES.SELF, customDeptIds: [] },
      ],
    });
    expect(await queryVisibleUserIds(selfScope)).toEqual(["u_created_by_east", "u_east_dev"]);
  });

  it("unions multiple Roles with OR semantics (CUSTOM + SELF, DEPT + CUSTOM) and round-trips via Redis", async () => {
    const customPlusSelf = makeSnapshot({
      userId: "u_east",
      deptId: east.id,
      deptPath: east.path,
      dataScopes: [
        {
          roleId: 10,
          roleCode: "custom_sales",
          dataScope: DATA_SCOPES.CUSTOM,
          customDeptIds: [eastSales.id],
        },
        { roleId: 11, roleCode: "self_role", dataScope: DATA_SCOPES.SELF, customDeptIds: [] },
      ],
    });

    // Verify Redis snapshot serialization preserves exact Data Scope union semantics
    const cacheKey = `authz:user:${customPlusSelf.userId}:test`;
    await redis.set(cacheKey, JSON.stringify(customPlusSelf), "EX", 60);
    const hydrated = JSON.parse((await redis.get(cacheKey))!) as AuthzSnapshot;

    expect(await queryVisibleUserIds(hydrated)).toEqual([
      "u_created_by_east",
      "u_east_dev",
      "u_east_sales",
    ]);

    const deptPlusCustom = makeSnapshot({
      userId: "u_east",
      deptId: east.id,
      deptPath: east.path,
      dataScopes: [
        { roleId: 12, roleCode: "own_dept", dataScope: DATA_SCOPES.DEPT, customDeptIds: [] },
        {
          roleId: 13,
          roleCode: "west_ops_view",
          dataScope: DATA_SCOPES.CUSTOM,
          customDeptIds: [westOps.id],
        },
      ],
    });
    expect(await queryVisibleUserIds(deptPlusCustom)).toEqual([
      "u_created_by_east",
      "u_east",
      "u_west_ops",
    ]);
  });

  it("fails closed (0 rows) when no active roles exist, CUSTOM list is empty, or deptId/deptPath is null", async () => {
    // 1. No active roles (or all roles disabled -> empty dataScopes)
    expect(await queryVisibleUserIds(makeSnapshot({ userId: "u_east", dataScopes: [] }))).toEqual(
      [],
    );

    // 2. CUSTOM with empty customDeptIds -> 0 rows
    expect(
      await queryVisibleUserIds(
        makeSnapshot({
          userId: "u_east",
          deptId: east.id,
          deptPath: east.path,
          dataScopes: [
            {
              roleId: 20,
              roleCode: "empty_custom",
              dataScope: DATA_SCOPES.CUSTOM,
              customDeptIds: [],
            },
          ],
        }),
      ),
    ).toEqual([]);

    // 3. Abnormal null deptId / deptPath with DEPT or DEPT_AND_CHILD -> 0 rows
    expect(
      await queryVisibleUserIds(
        makeSnapshot({
          userId: "u_east",
          deptId: null,
          deptPath: null,
          dataScopes: [
            { roleId: 21, roleCode: "dept_only", dataScope: DATA_SCOPES.DEPT, customDeptIds: [] },
            {
              roleId: 22,
              roleCode: "subtree_only",
              dataScope: DATA_SCOPES.DEPT_AND_CHILD,
              customDeptIds: [],
            },
          ],
        }),
      ),
    ).toEqual([]);

    // 4. Abnormal null deptId with DEPT + SELF -> still only returns SELF records, never leaks dept rows
    expect(
      await queryVisibleUserIds(
        makeSnapshot({
          userId: "u_east",
          deptId: null,
          deptPath: null,
          dataScopes: [
            { roleId: 23, roleCode: "dept_only", dataScope: DATA_SCOPES.DEPT, customDeptIds: [] },
            { roleId: 24, roleCode: "self_only", dataScope: DATA_SCOPES.SELF, customDeptIds: [] },
          ],
        }),
      ),
    ).toEqual(["u_created_by_east", "u_east_dev"]);
  });

  it("enforces identical Data Scope protection on write mutations and target Department checks", async () => {
    const eastSubtreeMgr = makeSnapshot({
      userId: "u_east",
      deptId: east.id,
      deptPath: east.path,
      dataScopes: [
        {
          roleId: 30,
          roleCode: "east_mgr",
          dataScope: DATA_SCOPES.DEPT_AND_CHILD,
          customDeptIds: [],
        },
      ],
    });

    // Attempting to UPDATE an out-of-scope West user affects 0 rows
    const blockedUpdate = await db
      .update(schema.sysUsers)
      .set({ name: "Tampered West" })
      .where(withDataScope(userCols, eastSubtreeMgr, eq(schema.sysUsers.id, "u_west")))
      .returning({ id: schema.sysUsers.id });
    expect(blockedUpdate).toHaveLength(0);

    // Updating an in-scope descendant EastDevFe user succeeds
    const allowedUpdate = await db
      .update(schema.sysUsers)
      .set({ name: "Updated East FE" })
      .where(withDataScope(userCols, eastSubtreeMgr, eq(schema.sysUsers.id, "u_east_fe")))
      .returning({ id: schema.sysUsers.id, name: schema.sysUsers.name });
    expect(allowedUpdate).toEqual([{ id: "u_east_fe", name: "Updated East FE" }]);

    // Confirm u_west remained untouched
    const [westRow] = await db
      .select()
      .from(schema.sysUsers)
      .where(eq(schema.sysUsers.id, "u_west"));
    expect(westRow?.name).toBe("User u_west");

    // Target Department write-scope checks
    expect(await isDeptInDataScope(db, eastSubtreeMgr, eastDevFe.id)).toBe(true);
    expect(await isDeptInDataScope(db, eastSubtreeMgr, westOps.id)).toBe(false);
    expect(await isDeptInDataScope(db, eastSubtreeMgr, root.id)).toBe(false);

    // Verify withDataScope also composes with multiple predicates safely
    const combined = await db
      .select({ id: schema.sysUsers.id })
      .from(schema.sysUsers)
      .where(
        and(withDataScope(userCols, eastSubtreeMgr, eq(schema.sysUsers.deptId, eastDevFe.id))),
      );
    expect(combined.map((r) => r.id)).toEqual(["u_east_fe"]);
  });

  it("enforces anti-privilege-escalation invariants for permissions, Data Scope, Super Admin, and super_admin Role", async () => {
    const deptManager = makeSnapshot({
      userId: "u_east",
      deptId: east.id,
      deptPath: east.path,
      permissions: [PERMISSIONS.SYSTEM_USER_LIST, PERMISSIONS.SYSTEM_USER_UPDATE],
      dataScopes: [
        {
          roleId: 40,
          roleCode: "east_mgr",
          dataScope: DATA_SCOPES.DEPT_AND_CHILD,
          customDeptIds: [],
        },
      ],
    });
    const superAdmin = makeSnapshot({
      userId: "u_root",
      isSuperAdmin: true,
      permissions: [],
    });

    // 1. Built-in super_admin role is immutable even for Super Admin
    expect(() => assertNotSuperAdminRole(SUPER_ADMIN_ROLE_CODE)).toThrow(AuthorizationGuardError);
    expect(() => assertNotSuperAdminRole("custom_role")).not.toThrow();

    // 2. Non-Super-Admin cannot modify/disable/delete/impersonate Super Admin; nobody can impersonate Super Admin
    expect(() => assertCanMutateTargetUser(deptManager, true)).toThrow(AuthorizationGuardError);
    expect(() => assertCanMutateTargetUser(deptManager, true, { isImpersonation: true })).toThrow(
      AuthorizationGuardError,
    );
    expect(() => assertCanMutateTargetUser(superAdmin, true, { isImpersonation: true })).toThrow(
      AuthorizationGuardError,
    );
    expect(() => assertCanMutateTargetUser(deptManager, false)).not.toThrow();

    // 3. Non-Super-Admin cannot grant permissions outside own set
    expect(() =>
      assertPermissionsWithinActorScope(deptManager, [PERMISSIONS.SYSTEM_USER_LIST]),
    ).not.toThrow();
    expect(() =>
      assertPermissionsWithinActorScope(deptManager, [
        PERMISSIONS.SYSTEM_USER_LIST,
        PERMISSIONS.SYSTEM_ROLE_DELETE,
      ]),
    ).toThrow(AuthorizationGuardError);
    expect(() =>
      assertPermissionsWithinActorScope(superAdmin, [PERMISSIONS.SYSTEM_ROLE_DELETE]),
    ).not.toThrow();

    // 4. Non-Super-Admin cannot grant broader Data Scope or out-of-scope CUSTOM departments
    await expect(assertDataScopeWithinActorScope(db, deptManager, DATA_SCOPES.ALL)).rejects.toThrow(
      AuthorizationGuardError,
    );
    await expect(
      assertDataScopeWithinActorScope(db, deptManager, DATA_SCOPES.CUSTOM, [
        eastDev.id,
        westOps.id,
      ]),
    ).rejects.toThrow(AuthorizationGuardError);
    await expect(
      assertDataScopeWithinActorScope(db, deptManager, DATA_SCOPES.CUSTOM, [
        eastDev.id,
        eastDevFe.id,
      ]),
    ).resolves.toBeUndefined();
    await expect(
      assertDataScopeWithinActorScope(db, deptManager, DATA_SCOPES.DEPT_AND_CHILD),
    ).resolves.toBeUndefined();
    await expect(
      assertDataScopeWithinActorScope(db, superAdmin, DATA_SCOPES.ALL),
    ).resolves.toBeUndefined();

    // 5. Subtree-anchor escalation guard: DEPT_AND_CHILD at leaf (eastDev) + CUSTOM([root])
    //    must NOT grant DEPT_AND_CHILD anchored at root, while eastDev/eastDevFe are allowed.
    const leafSubtreePlusRootCustom = makeSnapshot({
      userId: "u_east_dev",
      deptId: eastDev.id,
      deptPath: eastDev.path,
      permissions: [PERMISSIONS.SYSTEM_USER_CREATE, PERMISSIONS.SYSTEM_USER_UPDATE],
      dataScopes: [
        {
          roleId: 41,
          roleCode: "east_dev_subtree",
          dataScope: DATA_SCOPES.DEPT_AND_CHILD,
          customDeptIds: [],
        },
        {
          roleId: 42,
          roleCode: "root_custom",
          dataScope: DATA_SCOPES.CUSTOM,
          customDeptIds: [root.id],
        },
      ],
    });
    expect(isSubtreeInDataScope(leafSubtreePlusRootCustom, root.path)).toBe(false);
    expect(isSubtreeInDataScope(leafSubtreePlusRootCustom, eastDev.path)).toBe(true);
    expect(isSubtreeInDataScope(leafSubtreePlusRootCustom, eastDevFe.path)).toBe(true);

    await expect(
      assertDataScopeWithinActorScope(
        db,
        leafSubtreePlusRootCustom,
        DATA_SCOPES.DEPT_AND_CHILD,
        [],
        {
          targetDeptId: root.id,
          targetDeptPath: root.path,
        },
      ),
    ).rejects.toThrow(AuthorizationGuardError);
    await expect(
      assertDataScopeWithinActorScope(
        db,
        leafSubtreePlusRootCustom,
        DATA_SCOPES.DEPT_AND_CHILD,
        [],
        {
          targetDeptId: eastDevFe.id,
          targetDeptPath: eastDevFe.path,
        },
      ),
    ).resolves.toBeUndefined();

    // 6. Target-authority governance guard: co-located non-Super-Admin with ALL scope or higher permissions
    const colocatedAllScopeUser = makeSnapshot({
      userId: "u_east_all",
      deptId: east.id,
      deptPath: east.path,
      permissions: [PERMISSIONS.SYSTEM_USER_LIST],
      dataScopes: [
        { roleId: 43, roleCode: "global_reader", dataScope: DATA_SCOPES.ALL, customDeptIds: [] },
      ],
    });
    const colocatedHigherPermUser = makeSnapshot({
      userId: "u_east_role_admin",
      deptId: east.id,
      deptPath: east.path,
      permissions: [PERMISSIONS.SYSTEM_ROLE_DELETE],
      dataScopes: [
        { roleId: 44, roleCode: "role_deleter", dataScope: DATA_SCOPES.DEPT, customDeptIds: [] },
      ],
    });
    const colocatedLowerUser = makeSnapshot({
      userId: "u_east_lower",
      deptId: eastDev.id,
      deptPath: eastDev.path,
      permissions: [PERMISSIONS.SYSTEM_USER_LIST],
      dataScopes: [
        { roleId: 45, roleCode: "basic", dataScope: DATA_SCOPES.DEPT, customDeptIds: [] },
      ],
    });

    await expect(assertCanGovernTargetUser(db, deptManager, colocatedAllScopeUser)).rejects.toThrow(
      AuthorizationGuardError,
    );
    await expect(
      assertCanGovernTargetUser(db, deptManager, colocatedHigherPermUser),
    ).rejects.toThrow(AuthorizationGuardError);
    await expect(
      assertCanGovernTargetUser(db, deptManager, colocatedLowerUser),
    ).resolves.toBeUndefined();
    await expect(
      assertCanGovernTargetUser(db, superAdmin, colocatedAllScopeUser),
    ).resolves.toBeUndefined();

    // 7. Database-level partial unique index enforces a single root Department
    await expect(
      db.insert(schema.sysDepartments).values({
        parentId: null,
        name: "非法第二根部门",
        path: "999",
        sortOrder: 0,
        status: "active",
      }),
    ).rejects.toThrow();
  });
});
