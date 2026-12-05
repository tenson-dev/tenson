import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import { createDb, createDbPool, migrateDatabase } from "@workspace/db";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    testPgAdminUri: string;
    testPgTemplateDb: string;
    testRedisUrl: string;
  }
}

export const TEST_PG_TEMPLATE_DB = "tanstack_admin_test_template";
const TEST_REDIS_DATABASES = 64;

function withPgDatabase(connectionUri: string, databaseName: string): string {
  const url = new URL(connectionUri);
  url.pathname = `/${databaseName}`;
  return url.toString();
}

export async function setup(project: TestProject) {
  const [pgResult, redisResult] = await Promise.allSettled([
    new PostgreSqlContainer("postgres:17-alpine").start(),
    new RedisContainer("redis:7-alpine")
      .withCommand(["redis-server", "--databases", String(TEST_REDIS_DATABASES)])
      .start(),
  ]);

  if (pgResult.status === "rejected" || redisResult.status === "rejected") {
    await Promise.allSettled([
      pgResult.status === "fulfilled" ? pgResult.value.stop() : undefined,
      redisResult.status === "fulfilled" ? redisResult.value.stop() : undefined,
    ]);
    throw pgResult.status === "rejected"
      ? pgResult.reason
      : (redisResult as PromiseRejectedResult).reason;
  }

  const pgContainer = pgResult.value;
  const redisContainer = redisResult.value;

  const adminUri = pgContainer.getConnectionUri();
  const redisUrl = redisContainer.getConnectionUrl();

  try {
    // Pre-migrate a clean template database once per Vitest run so every test suite
    // clones an isolated, already-migrated PostgreSQL schema in milliseconds.
    const adminPool = createDbPool(adminUri, { max: 2 });
    try {
      await adminPool.query(`CREATE DATABASE "${TEST_PG_TEMPLATE_DB}"`);
    } finally {
      await adminPool.end();
    }

    const templatePool = createDbPool(withPgDatabase(adminUri, TEST_PG_TEMPLATE_DB), { max: 2 });
    try {
      await migrateDatabase(createDb(templatePool));
    } finally {
      await templatePool.end();
    }
  } catch (error) {
    await Promise.allSettled([pgContainer.stop(), redisContainer.stop()]);
    throw error;
  }

  project.provide("testPgAdminUri", adminUri);
  project.provide("testPgTemplateDb", TEST_PG_TEMPLATE_DB);
  project.provide("testRedisUrl", redisUrl);

  return async () => {
    await Promise.allSettled([pgContainer.stop(), redisContainer.stop()]);
  };
}
