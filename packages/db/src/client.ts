import { type HealthCheckResult, measureHealthCheck } from "@workspace/shared";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";

import * as schema from "./schema/index";

export type DbPool = Pool;
export type DatabaseHealthResult = HealthCheckResult;

export function createDbPool(
  connectionString: string,
  config?: Omit<PoolConfig, "connectionString">,
): Pool {
  return new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    ...config,
  });
}

export function createDb(pool: Pool) {
  return drizzle(pool, { schema });
}

export type Database = ReturnType<typeof createDb>;

export function checkDatabaseHealth(pool: Pool): Promise<DatabaseHealthResult> {
  return measureHealthCheck(async () => {
    await pool.query("SELECT 1");
  });
}
