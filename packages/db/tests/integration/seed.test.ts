import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { createDb, createDbPool, migrateDatabase, schema, seedRbacCore } from "@workspace/db";
import { EXPORT_CLEANUP_BUILTIN_KEY, type PERMISSION_CATALOG } from "@workspace/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("@workspace/db seed idempotency and Permission sync", () => {
  let pgContainer: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let pool: ReturnType<typeof createDbPool>;
  let db: ReturnType<typeof createDb>;

  beforeAll(async () => {
    pgContainer = await new PostgreSqlContainer("postgres:17-alpine").start();
    pool = createDbPool(pgContainer.getConnectionUri(), { max: 4 });
    db = createDb(pool);
    await migrateDatabase(db);
  }, 60_000);

  afterAll(async () => {
    await pool?.end();
    await pgContainer?.stop();
  });

  it("backfills builtinKey on legacy cleanup-expired-exports jobs and avoids duplicates after rename, regroup, and pause", async () => {
    await seedRbacCore(db);

    const exportJobsBefore = await db
      .select()
      .from(schema.sysJobs)
      .where(eq(schema.sysJobs.handlerKey, EXPORT_CLEANUP_BUILTIN_KEY));
    expect(exportJobsBefore).toHaveLength(1);
    expect(exportJobsBefore[0]?.builtinKey).toBe(EXPORT_CLEANUP_BUILTIN_KEY);

    // Simulate a legacy row created before builtinKey existed, then renamed, moved to another
    // group, and paused by an operator.
    await db
      .update(schema.sysJobs)
      .set({
        name: "自定义名称-过期导出清理",
        jobGroup: "maintenance",
        status: "paused",
        builtinKey: null,
        cronExpression: "30 3 * * *",
      })
      .where(eq(schema.sysJobs.id, exportJobsBefore[0]!.id));

    await seedRbacCore(db);

    const exportJobsAfter = await db
      .select()
      .from(schema.sysJobs)
      .where(eq(schema.sysJobs.handlerKey, EXPORT_CLEANUP_BUILTIN_KEY));
    expect(exportJobsAfter).toHaveLength(1);
    expect(exportJobsAfter[0]).toMatchObject({
      id: exportJobsBefore[0]!.id,
      name: "自定义名称-过期导出清理",
      jobGroup: "maintenance",
      status: "paused",
      builtinKey: EXPORT_CLEANUP_BUILTIN_KEY,
      cronExpression: "30 3 * * *",
    });
  });

  it("throws an explicit error when a child Permission is declared before its parent", async () => {
    const unorderedCatalog = [
      {
        code: "system:user:list",
        parentCode: "system:user",
        name: "用户列表",
        type: "ACTION" as const,
        routeKey: null,
        icon: null,
        sortOrder: 1,
      },
      {
        code: "system:user",
        parentCode: null,
        name: "用户管理",
        type: "MENU" as const,
        routeKey: "/system/users",
        icon: null,
        sortOrder: 1,
      },
    ];

    await expect(
      seedRbacCore(db, { permissionCatalog: unorderedCatalog as typeof PERMISSION_CATALOG }),
    ).rejects.toThrow(/declares parentCode "system:user" before its parent/i);
  });

  it("removes deprecated Permissions and their Role bindings cleanly on re-seed", async () => {
    const { superAdminRole } = await seedRbacCore(db);

    const [deprecatedParent] = await db
      .insert(schema.sysPermissions)
      .values({
        parentId: null,
        code: "legacy:deprecated:module",
        name: "废弃模块",
        type: "DIR",
        routeKey: null,
        icon: null,
        sortOrder: 999,
      })
      .returning({ id: schema.sysPermissions.id });

    const [deprecatedChild] = await db
      .insert(schema.sysPermissions)
      .values({
        parentId: deprecatedParent!.id,
        code: "legacy:deprecated:action",
        name: "废弃按钮",
        type: "ACTION",
        routeKey: null,
        icon: null,
        sortOrder: 1000,
      })
      .returning({ id: schema.sysPermissions.id });

    await db.insert(schema.sysRolePermissions).values({
      roleId: superAdminRole.id,
      permissionId: deprecatedChild!.id,
    });

    const result = await seedRbacCore(db);
    expect(result.removedPermissionCount).toBe(2);

    const remaining = await db
      .select({ code: schema.sysPermissions.code })
      .from(schema.sysPermissions)
      .where(eq(schema.sysPermissions.code, "legacy:deprecated:action"));
    expect(remaining).toEqual([]);
  });
});
