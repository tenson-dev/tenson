import { existsSync } from "node:fs";
import { resolve } from "node:path";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool, type PoolClient } from "pg";

import type { Database } from "./client";

const MIGRATIONS_FOLDER = resolve(import.meta.dirname, "../drizzle");

/**
 * PostgreSQL session advisory lock key serializing concurrent standalone migration runs across
 * replicas or CI jobs (`"tsamig"` ASCII-derived constant, distinct from `DEPT_TREE_ADVISORY_LOCK_KEY`).
 */
export const MIGRATION_ADVISORY_LOCK_KEY = 2026120801;

export function resolveMigrationsFolder(): string {
  if (!existsSync(MIGRATIONS_FOLDER)) {
    throw new Error(`Drizzle migrations folder not found at ${MIGRATIONS_FOLDER}`);
  }
  return MIGRATIONS_FOLDER;
}

/**
 * Programmatic migration helper for standalone migration CLI and integration test harnesses.
 * Never call this inside HTTP server or Worker startup code.
 */
export async function migrateDatabase(db: Database): Promise<void> {
  await migrate(db, { migrationsFolder: resolveMigrationsFolder() });
}

export interface RunDatabaseMigrationsResult {
  readonly migrationsFolder: string;
  readonly durationMs: number;
}

/**
 * Standalone production migration runner using only runtime `@workspace/db` dependencies
 * (no `drizzle-kit` required). Acquires a PostgreSQL session advisory lock on a dedicated
 * single-connection pool so concurrent pre-deploy steps serialize cleanly, then always unlocks
 * and closes the connection pool.
 */
export async function runDatabaseMigrations(
  databaseUrl: string,
): Promise<RunDatabaseMigrationsResult> {
  const migrationsFolder = resolveMigrationsFolder();
  const startedAt = Date.now();
  const pool = new Pool({
    connectionString: databaseUrl,
    max: 1,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  let client: PoolClient | null = null;
  let lockAcquired = false;

  try {
    client = await pool.connect();
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_ADVISORY_LOCK_KEY]);
    lockAcquired = true;

    const db = drizzle(client);
    await migrate(db, { migrationsFolder });

    return {
      migrationsFolder,
      durationMs: Math.max(0, Date.now() - startedAt),
    };
  } finally {
    if (client) {
      if (lockAcquired) {
        await client
          .query("SELECT pg_advisory_unlock($1)", [MIGRATION_ADVISORY_LOCK_KEY])
          .catch(() => undefined);
      }
      client.release();
    }
    await pool.end().catch(() => undefined);
  }
}
