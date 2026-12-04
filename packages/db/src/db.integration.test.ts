import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import { sql } from "drizzle-orm";
import { bigint, pgTable, text } from "drizzle-orm/pg-core";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkDatabaseHealth, createDb, createDbPool, ltree } from "./index";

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
});
