import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import type { PoolClient } from "pg";

import type { Database } from "./client";
import { createDbPool, type DbSslOptions } from "./pool";

const MIGRATIONS_FOLDER = resolve(import.meta.dirname, "../drizzle");
const MIGRATIONS_SCHEMA = "drizzle";
const MIGRATIONS_TABLE = "__drizzle_migrations";
const CONCURRENT_DDL_RE = /\b(?:CREATE\s+(?:UNIQUE\s+)?INDEX|DROP\s+INDEX)\s+CONCURRENTLY\b/iu;
const PER_STATEMENT_DIRECTIVE_RE = /--\s*drizzle-migration:\s*per-statement\b/iu;
const CONTRACT_PHASE_DIRECTIVE_RE = /--\s*drizzle-migration:\s*phase=contract\b/iu;
const BATCH_BACKFILL_AUDIT_LOG_IP_DIRECTIVE_RE =
  /--\s*drizzle-migration:\s*batch-backfill-audit-log-ip\b/iu;
const CREATE_CONCURRENT_INDEX_HEADER_RE =
  /\bCREATE\s+(UNIQUE\s+)?INDEX\s+CONCURRENTLY\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"([^"]+)"|([a-z_][a-z0-9_$]*))\s+ON\s+(?:(?:"[^"]+"|[a-z_][a-z0-9_$]*)\.)?(?:"([^"]+)"|([a-z_][a-z0-9_$]*))(?:\s+USING\s+([a-z_][a-z0-9_$]*))?\s*\(/iu;
const INDEXDEF_USING_RE = /\bUSING\s+[a-z_][a-z0-9_$]*\s*\(/iu;
const ADD_EXPORT_BIZ_TYPE_FK_RE =
  /\bALTER\s+TABLE\s+"sys_export_jobs"\s+ADD\s+CONSTRAINT\s+"sys_export_jobs_biz_type_sys_export_biz_types_code_fk"/iu;
const VALIDATE_EXPORT_BIZ_TYPE_FK_RE =
  /\bALTER\s+TABLE\s+"sys_export_jobs"\s+VALIDATE\s+CONSTRAINT\s+"sys_export_jobs_biz_type_sys_export_biz_types_code_fk"/iu;
const DEMO_ATTACHMENT_TABLE_RE = /"example_attachment_records"/iu;
const ADVISORY_LOCK_POLL_INTERVAL_MS = 50;
const DDL_LOCK_ATTEMPT_TIMEOUT_MS = 100;
const DDL_LOCK_RETRY_BACKOFF_MS = 50;
const AUDIT_LOG_IP_BACKFILL_BATCH_SIZE = 5_000;

export type MigrationPhase = "all" | "expand" | "contract";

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
  readonly exportBizTypes?: readonly string[];
  readonly lockTimeoutMs?: number;
  readonly phase?: MigrationPhase;
  /** Create optional demo/example tables (e.g. `example_attachment_records`). Defaults to `false`. */
  readonly includeDemoModules?: boolean;
}

export interface RunDatabaseMigrationsOptions {
  readonly lockTimeoutMs?: number;
  readonly statementTimeoutMs?: number;
  readonly ssl?: DbSslOptions;
  readonly exportBizTypes?: readonly string[];
  readonly phase?: MigrationPhase;
  readonly includeDemoModules?: boolean;
  readonly onPoolError?: (error: Error) => void;
}

function normalizeExportBizTypes(raw: readonly string[] | undefined): string[] {
  if (!raw?.length) return [];
  const unique = new Set<string>();
  for (const item of raw) {
    if (item.includes("\0")) {
      throw new Error("Invalid export biz_type code: NUL byte is not allowed");
    }
    if (item.trim().length === 0) {
      continue;
    }
    unique.add(item);
  }
  return [...unique];
}

function isContractPhaseMigration(statements: readonly string[]): boolean {
  return statements.some((stmt) => CONTRACT_PHASE_DIRECTIVE_RE.test(stmt));
}

async function runAuditLogIpBackfillBatch(
  db: Database,
  cursorId: string | null,
): Promise<string | null> {
  const batch = await db.execute<{ max_id: string | number | null; updated: string | number }>(
    cursorId === null
      ? sql`
        WITH candidate AS (
          SELECT "id"
          FROM "sys_audit_logs"
          ORDER BY "id"
          LIMIT ${AUDIT_LOG_IP_BACKFILL_BATCH_SIZE}
        ),
        updated_rows AS (
          UPDATE "sys_audit_logs" AS target
          SET "ip_text" = CASE
            WHEN masklen(target."ip") = CASE WHEN family(target."ip") = 4 THEN 32 ELSE 128 END
              THEN host(target."ip")
            ELSE text(target."ip")
          END
          FROM candidate
          WHERE target."id" = candidate."id"
            AND target."ip" IS NOT NULL
            AND target."ip_text" IS NULL
          RETURNING target."id"
        )
        SELECT
          (SELECT MAX("id")::text FROM candidate) AS max_id,
          (SELECT COUNT(*) FROM updated_rows) AS updated
      `
      : sql`
        WITH candidate AS (
          SELECT "id"
          FROM "sys_audit_logs"
          WHERE "id" > ${cursorId}::bigint
          ORDER BY "id"
          LIMIT ${AUDIT_LOG_IP_BACKFILL_BATCH_SIZE}
        ),
        updated_rows AS (
          UPDATE "sys_audit_logs" AS target
          SET "ip_text" = CASE
            WHEN masklen(target."ip") = CASE WHEN family(target."ip") = 4 THEN 32 ELSE 128 END
              THEN host(target."ip")
            ELSE text(target."ip")
          END
          FROM candidate
          WHERE target."id" = candidate."id"
            AND target."ip" IS NOT NULL
            AND target."ip_text" IS NULL
          RETURNING target."id"
        )
        SELECT
          (SELECT MAX("id")::text FROM candidate) AS max_id,
          (SELECT COUNT(*) FROM updated_rows) AS updated
      `,
  );
  const maxIdRaw = batch.rows[0]?.max_id;
  return maxIdRaw === null || maxIdRaw === undefined ? null : String(maxIdRaw);
}

/**
 * Backfills `sys_audit_logs.ip_text` from `sys_audit_logs.ip` (`inet`) in committed batches of
 * `AUDIT_LOG_IP_BACKFILL_BATCH_SIZE` rows using primary-key cursor pagination so large audit
 * tables never take a long table-wide lock or block concurrent reads/writes.
 */
async function batchBackfillAuditLogIpText(db: Database): Promise<void> {
  const columnCheck = await db.execute<{ ready: boolean }>(sql`
    SELECT (
      EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'sys_audit_logs'
          AND column_name = 'ip'
          AND udt_name = 'inet'
      )
      AND EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'sys_audit_logs'
          AND column_name = 'ip_text'
      )
    ) AS ready
  `);
  if (columnCheck.rows[0]?.ready !== true) {
    return;
  }

  let cursorId: string | null = null;
  for (;;) {
    const nextCursor = await runAuditLogIpBackfillBatch(db, cursorId);
    if (nextCursor === null || (cursorId !== null && BigInt(nextCursor) <= BigInt(cursorId))) {
      break;
    }
    cursorId = nextCursor;
  }
}

function extractPgErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === "string" && code.length > 0) {
      return code;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * Executes a DDL statement inside a short-bounded `SET LOCAL lock_timeout` retry loop so a
 * waiting `AccessExclusiveLock` (e.g. `ADD CONSTRAINT ... NOT VALID`) releases its lock-queue
 * slot every `DDL_LOCK_ATTEMPT_TIMEOUT_MS` instead of starving concurrent production readers
 * behind an in-flight read transaction.
 */
async function executeStatementWithLockRetry(
  db: Database,
  statement: string,
  lockTimeoutMs: number,
): Promise<void> {
  const hasDeadline = lockTimeoutMs > 0;
  const deadline = hasDeadline ? Date.now() + lockTimeoutMs : Number.POSITIVE_INFINITY;
  for (;;) {
    const remainingMs = deadline - Date.now();
    const attemptMs = hasDeadline
      ? Math.max(1, Math.min(DDL_LOCK_ATTEMPT_TIMEOUT_MS, remainingMs))
      : DDL_LOCK_ATTEMPT_TIMEOUT_MS;
    try {
      await db.transaction(async (tx) => {
        await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${attemptMs}ms'`));
        await tx.execute(sql.raw(statement));
      });
      return;
    } catch (error) {
      if (extractPgErrorCode(error) !== "55P03") {
        throw error;
      }
      const leftMs = deadline - Date.now();
      if (hasDeadline && leftMs <= 0) {
        throw error;
      }
      await delay(
        hasDeadline ? Math.min(DDL_LOCK_RETRY_BACKOFF_MS, leftMs) : DDL_LOCK_RETRY_BACKOFF_MS,
      );
    }
  }
}

async function seedConfiguredExportBizTypes(
  db: Database,
  exportBizTypes: readonly string[],
): Promise<void> {
  if (exportBizTypes.length === 0) return;
  const exists = await db.execute<{ exists: boolean }>(
    sql`SELECT to_regclass('public.sys_export_biz_types') IS NOT NULL AS exists`,
  );
  if (exists.rows[0]?.exists !== true) return;
  for (const code of exportBizTypes) {
    await db.execute(
      sql`INSERT INTO "sys_export_biz_types" ("code") VALUES (${code}) ON CONFLICT ("code") DO NOTHING`,
    );
  }
}

function requiresNonTransactionalExecution(statements: readonly string[]): boolean {
  return statements.some(
    (stmt) => CONCURRENT_DDL_RE.test(stmt) || PER_STATEMENT_DIRECTIVE_RE.test(stmt),
  );
}

interface ExpectedConcurrentIndexSpec {
  readonly indexName: string;
  readonly tableName: string;
  readonly accessMethod: string;
  readonly isUnique: boolean;
  readonly keyExpression: string;
  readonly predicate: string | null;
}

interface CatalogIndexMetadata {
  readonly exists: boolean;
  readonly isValid: boolean;
  readonly isReady: boolean;
  readonly isUnique: boolean;
  readonly tableName: string | null;
  readonly accessMethod: string | null;
  readonly indexDef: string | null;
  readonly predicate: string | null;
}

function extractBalancedParenthesized(
  source: string,
  openParenIndex: number,
): { content: string; closeIndex: number } | null {
  let depth = 0;
  for (let i = openParenIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        return {
          content: source.slice(openParenIndex + 1, i),
          closeIndex: i,
        };
      }
    }
  }
  return null;
}

function stripOuterParens(expr: string): string {
  let current = expr.trim();
  while (current.startsWith("(") && current.endsWith(")")) {
    const inner = extractBalancedParenthesized(current, 0);
    if (!inner || inner.closeIndex !== current.length - 1) {
      break;
    }
    current = inner.content.trim();
  }
  return current;
}

function normalizeSqlFragment(fragment: string | null): string | null {
  if (fragment === null) return null;
  const cleaned = stripOuterParens(fragment)
    .replaceAll('"', "")
    .replace(/\s+/gu, " ")
    .replace(/\s*\(\s*/gu, "(")
    .replace(/\s*\)\s*/gu, ")")
    .replace(/\s*,\s*/gu, ",")
    .trim()
    .toLowerCase();
  return stripOuterParens(cleaned);
}

function parseCreateConcurrentIndexSpec(statement: string): ExpectedConcurrentIndexSpec | null {
  const match = CREATE_CONCURRENT_INDEX_HEADER_RE.exec(statement);
  if (!match) return null;

  const isUnique = Boolean(match[1]);
  const indexName = match[2] ?? match[3];
  const tableName = match[4] ?? match[5];
  const accessMethod = (match[6] ?? "btree").toLowerCase();
  if (!indexName || !tableName) return null;

  const openParenIndex = match.index + match[0].length - 1;
  const keys = extractBalancedParenthesized(statement, openParenIndex);
  if (!keys) return null;

  const tail = statement
    .slice(keys.closeIndex + 1)
    .replace(/;\s*$/u, "")
    .trim();
  const whereMatch = /^WHERE\s+([\s\S]+)$/iu.exec(tail);
  const predicate = whereMatch?.[1]?.trim() ?? null;

  return {
    indexName,
    tableName,
    accessMethod,
    isUnique,
    keyExpression: keys.content,
    predicate,
  };
}

function extractKeyExpressionFromIndexDef(indexDef: string | null): string | null {
  if (!indexDef) return null;
  const match = INDEXDEF_USING_RE.exec(indexDef);
  if (!match) return null;
  const openParenIndex = match.index + match[0].length - 1;
  return extractBalancedParenthesized(indexDef, openParenIndex)?.content ?? null;
}

function verifyIndexDefinitionMatches(
  spec: ExpectedConcurrentIndexSpec,
  actual: CatalogIndexMetadata,
): string | null {
  if (actual.tableName !== spec.tableName) {
    return `table mismatch (expected "${spec.tableName}", found "${actual.tableName ?? "none"}")`;
  }
  if (actual.accessMethod?.toLowerCase() !== spec.accessMethod) {
    return `access method mismatch (expected "${spec.accessMethod}", found "${actual.accessMethod ?? "none"}")`;
  }
  if (actual.isUnique !== spec.isUnique) {
    return `uniqueness mismatch (expected unique=${spec.isUnique}, found unique=${actual.isUnique})`;
  }

  const expectedKeys = normalizeSqlFragment(spec.keyExpression);
  const actualKeys = normalizeSqlFragment(extractKeyExpressionFromIndexDef(actual.indexDef));
  if (expectedKeys !== actualKeys) {
    return `key expression mismatch (expected "${expectedKeys ?? ""}", found "${actualKeys ?? ""}")`;
  }

  const expectedPredicate = normalizeSqlFragment(spec.predicate);
  const actualPredicate = normalizeSqlFragment(actual.predicate);
  if (expectedPredicate !== actualPredicate) {
    return `predicate mismatch (expected "${expectedPredicate ?? "none"}", found "${actualPredicate ?? "none"}")`;
  }

  return null;
}

async function queryIndexMetadata(db: Database, indexName: string): Promise<CatalogIndexMetadata> {
  const result = await db.execute<{
    indisvalid: boolean;
    indisready: boolean;
    indisunique: boolean;
    table_name: string;
    access_method: string;
    index_def: string;
    predicate: string | null;
  }>(sql`
    SELECT
      i.indisvalid,
      i.indisready,
      i.indisunique,
      t.relname AS table_name,
      am.amname AS access_method,
      pg_get_indexdef(i.indexrelid) AS index_def,
      pg_get_expr(i.indpred, i.indrelid) AS predicate
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_am am ON am.oid = c.relam
    JOIN pg_class t ON t.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relname = ${indexName}
    LIMIT 1
  `);
  const row = result.rows[0];
  if (!row) {
    return {
      exists: false,
      isValid: false,
      isReady: false,
      isUnique: false,
      tableName: null,
      accessMethod: null,
      indexDef: null,
      predicate: null,
    };
  }
  return {
    exists: true,
    isValid: Boolean(row.indisvalid),
    isReady: Boolean(row.indisready),
    isUnique: Boolean(row.indisunique),
    tableName: row.table_name,
    accessMethod: row.access_method,
    indexDef: row.index_def,
    predicate: row.predicate ?? null,
  };
}

async function executeNonTransactionalStatement(
  db: Database,
  statement: string,
  lockTimeoutMs: number,
): Promise<void> {
  if (BATCH_BACKFILL_AUDIT_LOG_IP_DIRECTIVE_RE.test(statement)) {
    await batchBackfillAuditLogIpText(db);
    return;
  }
  const spec = parseCreateConcurrentIndexSpec(statement);
  if (!spec) {
    if (CONCURRENT_DDL_RE.test(statement)) {
      await db.execute(sql.raw(statement));
      return;
    }
    await executeStatementWithLockRetry(db, statement, lockTimeoutMs);
    return;
  }

  // A prior failed `CREATE [UNIQUE] INDEX CONCURRENTLY` leaves an INVALID catalog entry behind.
  // `IF NOT EXISTS` would silently skip it on retry, so drop any invalid remnant before rebuilding.
  // Conversely, if a valid index with the same name already exists with a different definition
  // (e.g. non-unique, wrong table, wrong key expression, or wrong predicate), abort immediately
  // without mutating existing objects or data so downstream migrations never drop legacy constraints.
  const existing = await queryIndexMetadata(db, spec.indexName);
  if (existing.exists) {
    if (!existing.isValid || !existing.isReady) {
      await db.execute(sql`DROP INDEX CONCURRENTLY IF EXISTS ${sql.identifier(spec.indexName)}`);
    } else {
      const mismatch = verifyIndexDefinitionMatches(spec, existing);
      if (mismatch) {
        throw new Error(
          `Existing index "${spec.indexName}" conflicts with required migration definition (${mismatch}; existing="${existing.indexDef ?? ""}")`,
        );
      }
      return;
    }
  }

  await db.execute(sql.raw(statement));

  const verified = await queryIndexMetadata(db, spec.indexName);
  if (!verified.exists || !verified.isValid || !verified.isReady) {
    throw new Error(
      `Concurrent index "${spec.indexName}" is not valid and ready after creation (exists=${verified.exists}, valid=${verified.isValid}, ready=${verified.isReady})`,
    );
  }
  const mismatch = verifyIndexDefinitionMatches(spec, verified);
  if (mismatch) {
    throw new Error(
      `Concurrent index "${spec.indexName}" does not match expected definition after creation (${mismatch}; actual="${verified.indexDef ?? ""}")`,
    );
  }
}

async function ensureDemoAttachmentTable(db: Database): Promise<void> {
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS "example_attachment_records" (
      "id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (
        sequence name "example_attachment_records_id_seq"
        INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1
      ),
      "record_no" text NOT NULL,
      "dept_id" bigint NOT NULL,
      "created_by" text NOT NULL,
      CONSTRAINT "example_attachment_records_record_no_unique" UNIQUE("record_no")
    )
  `);
  await db.execute(sql`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'example_attachment_records_dept_id_sys_departments_id_fk'
      ) THEN
        ALTER TABLE "example_attachment_records"
          ADD CONSTRAINT "example_attachment_records_dept_id_sys_departments_id_fk"
          FOREIGN KEY ("dept_id") REFERENCES "public"."sys_departments"("id")
          ON DELETE restrict ON UPDATE no action;
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'example_attachment_records_created_by_sys_users_id_fk'
      ) THEN
        ALTER TABLE "example_attachment_records"
          ADD CONSTRAINT "example_attachment_records_created_by_sys_users_id_fk"
          FOREIGN KEY ("created_by") REFERENCES "public"."sys_users"("id")
          ON DELETE restrict ON UPDATE no action;
      END IF;
    END $$
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "example_attachment_records_dept_id_idx"
      ON "example_attachment_records" USING btree ("dept_id")
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS "example_attachment_records_created_by_idx"
      ON "example_attachment_records" USING btree ("created_by")
  `);
}

async function applyMigrationsToDb(
  db: Database,
  migrationsFolder: string,
  exportBizTypes: readonly string[] = [],
  lockTimeoutMs: number = DEFAULT_MIGRATION_LOCK_TIMEOUT_MS,
  phase: MigrationPhase = "all",
  includeDemoModules = false,
): Promise<void> {
  const migrations = readMigrationFiles({ migrationsFolder });

  await db.execute(sql`CREATE SCHEMA IF NOT EXISTS ${sql.identifier(MIGRATIONS_SCHEMA)}`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS ${sql.identifier(MIGRATIONS_SCHEMA)}.${sql.identifier(MIGRATIONS_TABLE)} (
      id SERIAL PRIMARY KEY,
      hash text NOT NULL,
      created_at bigint
    )
  `);

  const applied = await db.execute<{ hash: string; created_at: string | number | null }>(sql`
    SELECT hash, created_at
    FROM ${sql.identifier(MIGRATIONS_SCHEMA)}.${sql.identifier(MIGRATIONS_TABLE)}
  `);
  const appliedHashes = new Set<string>();
  const appliedCreatedAts = new Set<number>();
  for (const row of applied.rows) {
    if (typeof row.hash === "string") {
      appliedHashes.add(row.hash);
    }
    if (row.created_at !== undefined && row.created_at !== null) {
      appliedCreatedAts.add(Number(row.created_at));
    }
  }

  for (const migration of migrations) {
    if (appliedHashes.has(migration.hash) || appliedCreatedAts.has(migration.folderMillis)) {
      continue;
    }
    if (phase === "expand" && isContractPhaseMigration(migration.sql)) {
      continue;
    }

    if (requiresNonTransactionalExecution(migration.sql)) {
      for (const stmt of migration.sql) {
        if (!includeDemoModules && DEMO_ATTACHMENT_TABLE_RE.test(stmt)) {
          continue;
        }
        if (stmt.trim().length > 0) {
          if (
            exportBizTypes.length > 0 &&
            (ADD_EXPORT_BIZ_TYPE_FK_RE.test(stmt) || VALIDATE_EXPORT_BIZ_TYPE_FK_RE.test(stmt))
          ) {
            await seedConfiguredExportBizTypes(db, exportBizTypes);
          }
          await executeNonTransactionalStatement(db, stmt, lockTimeoutMs);
        }
      }
      await db.execute(sql`
        INSERT INTO ${sql.identifier(MIGRATIONS_SCHEMA)}.${sql.identifier(MIGRATIONS_TABLE)} ("hash", "created_at")
        VALUES (${migration.hash}, ${migration.folderMillis})
      `);
      continue;
    }

    const txDeadline = lockTimeoutMs > 0 ? Date.now() + lockTimeoutMs : Number.POSITIVE_INFINITY;
    for (;;) {
      const remainingMs = txDeadline - Date.now();
      const attemptMs =
        lockTimeoutMs > 0
          ? Math.max(1, Math.min(DDL_LOCK_ATTEMPT_TIMEOUT_MS, remainingMs))
          : DDL_LOCK_ATTEMPT_TIMEOUT_MS;
      try {
        await db.transaction(async (tx) => {
          await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${attemptMs}ms'`));
          for (const stmt of migration.sql) {
            if (!includeDemoModules && DEMO_ATTACHMENT_TABLE_RE.test(stmt)) {
              continue;
            }
            if (stmt.trim().length > 0) {
              await tx.execute(sql.raw(stmt));
            }
          }
          await tx.execute(sql`
            INSERT INTO ${sql.identifier(MIGRATIONS_SCHEMA)}.${sql.identifier(MIGRATIONS_TABLE)} ("hash", "created_at")
            VALUES (${migration.hash}, ${migration.folderMillis})
          `);
        });
        break;
      } catch (error) {
        if (extractPgErrorCode(error) !== "55P03") {
          throw error;
        }
        const leftMs = txDeadline - Date.now();
        if (lockTimeoutMs > 0 && leftMs <= 0) {
          throw error;
        }
        await delay(
          lockTimeoutMs > 0
            ? Math.min(DDL_LOCK_RETRY_BACKOFF_MS, leftMs)
            : DDL_LOCK_RETRY_BACKOFF_MS,
        );
      }
    }
  }

  await seedConfiguredExportBizTypes(db, exportBizTypes);
  if (includeDemoModules) {
    await ensureDemoAttachmentTable(db);
  }
}

/**
 * Programmatic migration helper for standalone migration CLI and integration test harnesses.
 * Never call this inside HTTP server or Worker startup code.
 * Supports both transactional DDL migrations and non-transactional `CONCURRENTLY` / per-statement migrations.
 */
export async function migrateDatabase(
  db: Database,
  options: ApplyMigrationsOptions = {},
): Promise<void> {
  const exportBizTypes = normalizeExportBizTypes(options.exportBizTypes);
  const lockTimeoutMs = Math.max(
    0,
    Math.trunc(options.lockTimeoutMs ?? DEFAULT_MIGRATION_LOCK_TIMEOUT_MS),
  );
  await applyMigrationsToDb(
    db,
    options.migrationsFolder ?? resolveMigrationsFolder(),
    exportBizTypes,
    lockTimeoutMs,
    options.phase ?? "all",
    options.includeDemoModules ?? false,
  );
}

export interface RunDatabaseMigrationsResult {
  readonly migrationsFolder: string;
  readonly durationMs: number;
}

/**
 * Standalone production migration runner using only runtime `@workspace/db` dependencies
 * (no `drizzle-kit` required). Acquires a PostgreSQL session advisory lock on a dedicated
 * single-connection pool via non-blocking `pg_try_advisory_lock` polling guarded by `lock_timeout`
 * and `statement_timeout`, applies pending migrations (including non-transactional `CONCURRENTLY`
 * index builds with invalid-index cleanup and post-build `indisvalid` verification), then unlocks and closes.
 */
export async function runDatabaseMigrations(
  databaseUrl: string,
  options: RunDatabaseMigrationsOptions = {},
): Promise<RunDatabaseMigrationsResult> {
  const migrationsFolder = resolveMigrationsFolder();
  const exportBizTypes = normalizeExportBizTypes(options.exportBizTypes);
  const startedAt = Date.now();
  const lockTimeoutMs = Math.max(
    0,
    Math.trunc(options.lockTimeoutMs ?? DEFAULT_MIGRATION_LOCK_TIMEOUT_MS),
  );
  const statementTimeoutMs = Math.max(
    0,
    Math.trunc(options.statementTimeoutMs ?? DEFAULT_MIGRATION_STATEMENT_TIMEOUT_MS),
  );
  const pool = createDbPool(databaseUrl, {
    max: 1,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    lock_timeout: lockTimeoutMs,
    statement_timeout: statementTimeoutMs,
    idle_in_transaction_session_timeout: 0,
    ...(options.ssl !== undefined ? { sslOptions: options.ssl } : {}),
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
    await applyMigrationsToDb(
      db,
      migrationsFolder,
      exportBizTypes,
      lockTimeoutMs,
      options.phase ?? "all",
      options.includeDemoModules ?? false,
    );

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
