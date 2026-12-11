import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import { LOG_RETENTION_CONFIGS } from "@workspace/shared";
import { systemSettings } from "@workspace/shared/settings";
import { and, eq, inArray, sql } from "drizzle-orm";
import { bigint, pgTable, text } from "drizzle-orm/pg-core";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  checkDatabaseHealth,
  createDb,
  createDbPool,
  ltree,
  migrateDatabase,
  schema,
  seedRbacCore,
} from "./index";

const sampleNodes = pgTable("test_ltree_nodes", {
  id: bigint("id", { mode: "number" }).primaryKey(),
  name: text("name").notNull(),
  path: ltree("path").notNull(),
});

describe("@workspace/db integration (PostgreSQL 17 + Redis 7)", () => {
  let pgContainer: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let redisContainer: Awaited<ReturnType<RedisContainer["start"]>>;
  let pool: ReturnType<typeof createDbPool>;
  let db: ReturnType<typeof createDb>;
  let redis: Redis;

  beforeAll(async () => {
    [pgContainer, redisContainer] = await Promise.all([
      new PostgreSqlContainer("postgres:17-alpine").start(),
      new RedisContainer("redis:7-alpine").start(),
    ]);

    pool = createDbPool(pgContainer.getConnectionUri());
    db = createDb(pool);
    redis = new Redis(redisContainer.getConnectionUrl());

    await db.execute(sql`CREATE EXTENSION IF NOT EXISTS ltree`);
    await db.execute(sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`);
    await db.execute(sql`
      CREATE TABLE test_ltree_nodes (
        id BIGINT PRIMARY KEY,
        name TEXT NOT NULL,
        path LTREE NOT NULL
      )
    `);
    await db.execute(sql`CREATE INDEX idx_test_ltree_path ON test_ltree_nodes USING GIST (path)`);
  });

  afterAll(async () => {
    await Promise.allSettled([
      redis?.quit(),
      pool?.end(),
      pgContainer?.stop(),
      redisContainer?.stop(),
    ]);
  });

  it("reports healthy for a live PostgreSQL pool and responds to Redis PING", async () => {
    const dbHealth = await checkDatabaseHealth(pool);
    expect(dbHealth.ok).toBe(true);
    expect(dbHealth.latencyMs).toBeGreaterThanOrEqual(0);

    const pong = await redis.ping();
    expect(pong).toBe("PONG");
  });

  it("reports unhealthy when probing an unreachable database pool", async () => {
    const badPool = createDbPool("postgresql://invalid:invalid@127.0.0.1:1/nonexistent", {
      connectionTimeoutMillis: 1000,
    });
    try {
      const result = await checkDatabaseHealth(badPool);
      expect(result.ok).toBe(false);
    } finally {
      await badPool.end();
    }
  });

  it("stores and queries hierarchical paths via the custom ltree column type", async () => {
    await db.insert(sampleNodes).values([
      { id: 1, name: "HQ", path: "1" },
      { id: 10, name: "Engineering", path: "1.10" },
      { id: 102, name: "Backend", path: "1.10.102" },
      { id: 20, name: "Sales", path: "1.20" },
    ]);

    const subtree = await db
      .select()
      .from(sampleNodes)
      .where(sql`${sampleNodes.path} <@ ${"1.10"}::ltree`)
      .orderBy(sampleNodes.id);

    expect(subtree.map((row) => ({ id: row.id, path: row.path }))).toEqual([
      { id: 10, path: "1.10" },
      { id: 102, path: "1.10.102" },
    ]);
  });

  it("applies Spec 04 migrations, enforces DB constraints, and preserves operator edits across seedRbacCore re-runs", async () => {
    await migrateDatabase(db);

    const firstSeed = await seedRbacCore(db);
    expect(firstSeed.seededDictionaryCount).toBe(5);
    const managedKeys = systemSettings.groups.flatMap(({ settings }) =>
      settings.map(({ key }) => key),
    );
    const registeredOverrides = () =>
      db.select().from(schema.sysConfigs).where(inArray(schema.sysConfigs.configKey, managedKeys));
    expect(await registeredOverrides()).toEqual([]);

    const [commonStatusDict] = await db
      .select()
      .from(schema.sysDictTypes)
      .where(eq(schema.sysDictTypes.code, "sys_common_status"))
      .limit(1);
    expect(commonStatusDict).toBeDefined();

    // Enforce unique (dict_type_id, value)
    await expect(
      db.insert(schema.sysDictData).values({
        dictTypeId: commonStatusDict!.id,
        label: "重复启用",
        value: "active",
      }),
    ).rejects.toThrow();

    // Enforce partial unique index sys_dict_data_single_default_uidx (at most one is_default = true)
    await expect(
      db.insert(schema.sysDictData).values({
        dictTypeId: commonStatusDict!.id,
        label: "第二个默认项",
        value: "extra_default",
        isDefault: true,
      }),
    ).rejects.toThrow();

    // Simulate operator switching default item and deleting seeded `active` item, then re-seeding
    await db
      .delete(schema.sysDictData)
      .where(
        and(
          eq(schema.sysDictData.dictTypeId, commonStatusDict!.id),
          eq(schema.sysDictData.value, "active"),
        ),
      );
    await db
      .update(schema.sysDictData)
      .set({ isDefault: true })
      .where(
        and(
          eq(schema.sysDictData.dictTypeId, commonStatusDict!.id),
          eq(schema.sysDictData.value, "disabled"),
        ),
      );

    await seedRbacCore(db);
    expect(await registeredOverrides()).toEqual([]);

    const afterReseedItems = await db
      .select()
      .from(schema.sysDictData)
      .where(eq(schema.sysDictData.dictTypeId, commonStatusDict!.id));
    expect(
      afterReseedItems.map((item) => ({ value: item.value, isDefault: item.isDefault })),
    ).toEqual([{ value: "disabled", isDefault: true }]);

    // Enforce sys_configs unique config_key and sys_notice_reads composite PK.
    const customConfig = { configKey: "business.test", name: "参数", configValue: "example" };
    await db.insert(schema.sysConfigs).values(customConfig);
    await expect(db.insert(schema.sysConfigs).values(customConfig)).rejects.toThrow();

    await db.insert(schema.sysUsers).values({
      id: "notice_test_user",
      name: "Notice Reader",
      email: "notice_reader@example.com",
      username: "notice_test_user",
      passwordHash: "unused-test-password-hash",
    });
    const [notice] = await db
      .insert(schema.sysNotices)
      .values({
        title: "维护通知",
        noticeType: "notice",
        content: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "Planned maintenance" }] },
          ],
        },
        status: "published",
        createdBy: "notice_test_user",
      })
      .returning();
    expect(notice).toBeDefined();

    await db.insert(schema.sysNoticeReads).values({
      noticeId: notice!.id,
      userId: "notice_test_user",
    });
    await expect(
      db.insert(schema.sysNoticeReads).values({
        noticeId: notice!.id,
        userId: "notice_test_user",
      }),
    ).rejects.toThrow();
  });

  it("seeds the three built-in log retention System Configs and preserves changes on re-seed", async () => {
    await migrateDatabase(db);
    await seedRbacCore(db);

    const { audit, login, job } = LOG_RETENTION_CONFIGS;
    const retentionConfigs = () =>
      db
        .select({
          configKey: schema.sysConfigs.configKey,
          configValue: schema.sysConfigs.configValue,
          isBuiltin: schema.sysConfigs.isBuiltin,
        })
        .from(schema.sysConfigs)
        .where(inArray(schema.sysConfigs.configKey, [audit.key, login.key, job.key]))
        .orderBy(schema.sysConfigs.configKey);

    const expected = [
      { configKey: audit.key, configValue: "180", isBuiltin: true },
      { configKey: job.key, configValue: "30", isBuiltin: true },
      { configKey: login.key, configValue: "90", isBuiltin: true },
    ];
    expect(await retentionConfigs()).toEqual(expected);

    await db
      .update(schema.sysConfigs)
      .set({ configValue: "0" })
      .where(eq(schema.sysConfigs.configKey, audit.key));
    await seedRbacCore(db);
    expect(await retentionConfigs()).toEqual([
      { configKey: audit.key, configValue: "0", isBuiltin: true },
      ...expected.slice(1),
    ]);
  });
});
