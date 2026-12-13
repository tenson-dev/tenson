import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";

import type { Database } from "./client";
import { createDbPool, type DbSslOptions, resolveDbSslConfig } from "./pool";

const MIGRATIONS_FOLDER = resolve(import.meta.dirname, "../drizzle");
const MIGRATIONS_SCHEMA = "drizzle";
const MIGRATIONS_TABLE = "__drizzle_migrations";
const CONCURRENT_DDL_RE = /\b(?:CREATE\s+(?:UNIQUE\s+)?INDEX|DROP\s+INDEX)\s+CONCURRENTLY\b/iu;
const ADVISORY_LOCK_POLL_INTERVAL_MS = 50;

export const DEFAULT_MIGRATION_LOCK_TIMEOUT_MS = 10_000;
export const DEFAULT_MIGRATION_STATEMENT_TIMEOUT_MS = 120_000;

/**
 * PostgreSQL session advisory lock key serializing concurrent standalone migration runs across
 * replicas or CI jobs (`"tsamig"` ASCII-derived constant, distinct from `DEPT_TREE_ADVISORY_LOCK_KEY`).
 */
export const MIGRATION_ADVISORY_LOCK_KEY = 2026120801;

function createLockTimeoutError(lockTimeoutMs: number): Error & { code: string } {
  const error = new Error(
    `Failed to acquire database migration advisory lock within ${lockTimeoutMs}ms`,
  ) as Error & { code: string };
  error.code = "55P03";
  return error;
}

/**
 * Polls `pg_try_advisory_lock` instead of blocking in `pg_advisory_lock`.
 *
 * A waiting `SELECT pg_advisory_lock(...)` holds an active backend virtual transaction snapshot,
 * which deadlocks (`40P01`) against another session executing `CREATE INDEX CONCURRENTLY` while
 * holding the same advisory lock. Short non-blocking `pg_try_advisory_lock` probes release their
 * snapshot immediately between retries, allowing concurrent index builds to complete safely.
 */
async function acquireMigrationAdvisoryLock(
  client: PoolClient,
  lockTimeoutMs: number,
): Promise<void> {
  const deadline = lockTimeoutMs > 0 ? Date.now() + lockTimeoutMs : Number.POSITIVE_INFINITY;
  for (;;) {
    const result = await client.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_lock($1) AS acquired",
      [MIGRATION_ADVISORY_LOCK_KEY],
    );
    if (result.rows[0]?.acquired === true) {
      return;
    }

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      throw createLockTimeoutError(lockTimeoutMs);
    }

    await delay(Math.min(ADVISORY_LOCK_POLL_INTERVAL_MS, remainingMs));
  }
}

export function resolveMigrationsFolder(): string {
  if (!existsSync(MIGRATIONS_FOLDER)) {
    throw new Error(`Drizzle migrations folder not found at ${MIGRATIONS_FOLDER}`);
  }
  return MIGRATIONS_FOLDER;
}

export interface ApplyMigrationsOptions {
  readonly migrationsFolder?: string;
}

export interface RunDatabaseMigrationsOptions {
  readonly lockTimeoutMs?: number;
  readonly statementTimeoutMs?: number;
  readonly ssl?: DbSslOptions;
  readonly onPoolError?: (error: Error) => void;
}

function requiresNonTransactionalExecution(statements: readonly string[]): boolean {
  return statements.some((stmt) => CONCURRENT_DDL_RE.test(stmt));
}

async function applyMigrationsToDb(db: Database, migrationsFolder: string): Promise<void> {
  const migrations = readMigrationFiles({ migrationsFolder });

  await db.execute(sql`CREATE SCHEMA IF NOT EXISTS ${sql.identifier(MIGRATIONS_SCHEMA)}`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS ${sql.identifier(MIGRATIONS_SCHEMA)}.${sql.identifier(MIGRATIONS_TABLE)} (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at bigint
    )
  `);

  const latest = await db.execute<{ created_at: string | number | null }>(sql`
    SELECT created_at
    FROM ${sql.identifier(MIGRATIONS_SCHEMA)}.${sql.identifier(MIGRATIONS_TABLE)}
    ORDER BY created_at DESC
    LIMIT 1
  `);
  const lastCreatedAt =
    latest.rows[0]?.created_at !== undefined && latest.rows[0]?.created_at !== null
      ? Number(latest.rows[0].created_at)
      : null;

  for (const migration of migrations) {
    if (lastCreatedAt !== null && lastCreatedAt >= migration.folderMillis) {
      continue;
    }

    if (requiresNonTransactionalExecution(migration.sql)) {
      for (const stmt of migration.sql) {
        if (stmt.trim().length > 0) {
          await db.execute(sql.raw(stmt));
        }
      }
      await db.execute(sql`
        INSERT INTO ${sql.identifier(MIGRATIONS_SCHEMA)}.${sql.identifier(MIGRATIONS_TABLE)} ("hash", "created_at")
        VALUES (${migration.hash}, ${migration.folderMillis})
      `);
      continue;
    }

    await db.transaction(async (tx) => {
      for (const stmt of migration.sql) {
        if (stmt.trim().length > 0) {
          await tx.execute(sql.raw(stmt));
        }
      }
      await tx.execute(sql`
        INSERT INTO ${sql.identifier(MIGRATIONS_SCHEMA)}.${sql.identifier(MIGRATIONS_TABLE)} ("hash", "created_at")
        VALUES (${migration.hash}, ${migration.folderMillis})
      `);
    });
  }
}

/**
 * Programmatic migration helper for standalone migration CLI and integration test harnesses.
 * Never call this inside HTTP server or Worker startup code.
 * Supports both transactional DDL migrations and non-transactional `CONCURRENTLY` index migrations.
 */
export async function migrateDatabase(
  db: Database,
  options: ApplyMigrationsOptions = {},
): Promise<void> {
  await applyMigrationsToDb(db, options.migrationsFolder ?? resolveMigrationsFolder());
}

export interface RunDatabaseMigrationsResult {
  readonly migrationsFolder: string;
  readonly durationMs: number;
}

/**
 * Standalone production migration runner using only runtime `@workspace/db` dependencies
 * (no `drizzle-kit` required). Acquires a PostgreSQL session advisory lock on a dedicated
 * single-connection pool guarded by `lock_timeout` and `statement_timeout`, applies pending
 * migrations (including non-transactional `CONCURRENTLY` index builds), then unlocks and closes.
 */
export async function runDatabaseMigrations(
  databaseUrl: string,
  options: RunDatabaseMigrationsOptions = {},
): Promise<RunDatabaseMigrationsResult> {
  const migrationsFolder = resolveMigrationsFolder();
  const startedAt = Date.now();
  const lockTimeoutMs = Math.max(
    0,
    Math.trunc(options.lockTimeoutMs ?? DEFAULT_MIGRATION_LOCK_TIMEOUT_MS),
  );
  const statementTimeoutMs = Math.max(
    0,
    Math.trunc(options.statementTimeoutMs ?? DEFAULT_MIGRATION_STATEMENT_TIMEOUT_MS),
  );
  const ssl = resolveDbSslConfig(options.ssl);
  const pool = createDbPool(databaseUrl, {
    max: 1,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    lock_timeout: lockTimeoutMs,
    statement_timeout: statementTimeoutMs,
    idle_in_transaction_session_timeout: 0,
    ...(ssl !== undefined ? { ssl } : {}),
    onPoolError: options.onPoolError,
  });
  let client: PoolClient | null = null;
  let lockAcquired = false;

  try {
    client = await pool.connect();
    await client.query(`SET lock_timeout = ${lockTimeoutMs}`);
    await client.query(`SET statement_timeout = ${statementTimeoutMs}`);
    await acquireMigrationAdvisoryLock(client, lockTimeoutMs);
    lockAcquired = true;

    const db = drizzle(client) as unknown as Database;
    await applyMigrationsToDb(db, migrationsFolder);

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
