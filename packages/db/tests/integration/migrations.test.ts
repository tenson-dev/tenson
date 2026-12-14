import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import {
  createDb,
  createDbPool,
  MIGRATION_ADVISORY_LOCK_KEY,
  runDatabaseMigrations,
  schema,
} from "@workspace/db";
import { migrateTestDatabaseThrough } from "@workspace/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

function runNodeScript(
  args: string[],
  env: Record<string, string | undefined>,
  cwd: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, args, {
      cwd,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolvePromise({ code, stdout, stderr });
    });
  });
}

describe("@workspace/db standalone production migration CLI", () => {
  let pgContainer: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let databaseUrl: string;

  beforeAll(async () => {
    pgContainer = await new PostgreSqlContainer("postgres:17-alpine").start();
    databaseUrl = pgContainer.getConnectionUri();
  }, 120_000);

  afterAll(async () => {
    await pgContainer?.stop();
  });

  it("serializes concurrent migration runs safely via PostgreSQL advisory lock and stays idempotent", async () => {
    const [first, second] = await Promise.all([
      runDatabaseMigrations(databaseUrl, { lockTimeoutMs: 30_000 }),
      runDatabaseMigrations(databaseUrl, { lockTimeoutMs: 30_000 }),
    ]);

    expect(first.durationMs).toBeGreaterThanOrEqual(0);
    expect(second.durationMs).toBeGreaterThanOrEqual(0);

    const pool = createDbPool(databaseUrl, { max: 1 });
    try {
      const db = createDb(pool);
      const result = await db.execute<{ count: string }>(
        sql`SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations`,
      );
      expect(Number(result.rows[0]?.count ?? 0)).toBeGreaterThan(0);
    } finally {
      await pool.end();
    }
  });

  it("upgrades a populated 0016 database and retains User references while expiring credentials", async () => {
    const pool = createDbPool(databaseUrl, { max: 1 });
    try {
      await pool.query("CREATE DATABASE native_auth_upgrade");
    } finally {
      await pool.end();
    }

    const legacyUrl = new URL(databaseUrl);
    legacyUrl.pathname = "/native_auth_upgrade";
    const legacyPool = createDbPool(legacyUrl.href, { max: 1 });
    const db = createDb(legacyPool);
    try {
      await migrateTestDatabaseThrough(db, 16);
      await db.execute(sql`
        INSERT INTO sys_departments (name, path) VALUES ('Legacy Department', '1');
        INSERT INTO sys_roles (code, name, data_scope) VALUES ('legacy_role', 'Legacy Role', 'SELF');
        INSERT INTO "user" (id, username, name, email, banned, dept_id)
          VALUES ('legacy-operator', 'legacy-operator', 'Legacy Operator', 'operator@example.test', NULL, 1);
        INSERT INTO "user" (id, name, email, banned, dept_id, created_by, locale, timezone)
          VALUES ('legacy-target', 'Legacy Target', 'target@example.test', true, 1, 'legacy-operator', 'ja-JP', 'Asia/Tokyo');
        INSERT INTO sys_user_roles (user_id, role_id) VALUES ('legacy-target', 1);
        INSERT INTO sys_audit_logs (user_id, impersonated_by, session_id, action, method, path, duration_ms, status_code)
          VALUES ('legacy-target', 'legacy-operator', 'legacy-session', 'read', 'GET', '/api/me', 1, 200);
        INSERT INTO account (id, account_id, provider_id, user_id, password)
          VALUES ('legacy-account', 'legacy-operator', 'credential', 'legacy-operator', 'legacy-password-hash');
        INSERT INTO session (id, user_id, token, expires_at)
          VALUES ('legacy-session', 'legacy-target', 'legacy-session-credential', now() + interval '1 day');
        INSERT INTO verification (id, identifier, value, expires_at)
          VALUES ('legacy-reset', 'legacy-target', 'legacy-reset-credential', now() + interval '30 minutes');
      `);

      // A User inserted without a login username needs an explicit assignment before
      // upgrading. Ensure the failed migration leaves all legacy data accessible.
      await expect(runDatabaseMigrations(legacyUrl.href)).rejects.toMatchObject({
        cause: { code: "23502", column: "username" },
      });
      const legacy = await db.execute(
        sql`SELECT id FROM "user" WHERE id = 'legacy-target' AND username IS NULL`,
      );
      expect(legacy.rows).toEqual([{ id: "legacy-target" }]);
      expect((await db.execute(sql`SELECT id FROM session`)).rows).toEqual([
        { id: "legacy-session" },
      ]);
      await db.execute(
        sql`UPDATE "user" SET username = 'legacy-target' WHERE id = 'legacy-target'`,
      );

      await runDatabaseMigrations(legacyUrl.href);
      await runDatabaseMigrations(legacyUrl.href);

      const upgradedUsers = await db.select().from(schema.sysUsers).orderBy(schema.sysUsers.id);
      expect(upgradedUsers).toMatchObject([
        { id: "legacy-operator", username: "legacy-operator", banned: false, deptId: 1 },
        {
          id: "legacy-target",
          username: "legacy-target",
          banned: true,
          deptId: 1,
          createdBy: "legacy-operator",
          locale: "ja-JP",
          timezone: "Asia/Tokyo",
        },
      ]);
      for (const user of upgradedUsers) {
        expect(user.passwordHash).toMatch(
          /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/u,
        );
      }
      expect(await db.select().from(schema.sysUserRoles)).toEqual([
        { userId: "legacy-target", roleId: 1 },
      ]);
      const [auditLog] = await db.select().from(schema.sysAuditLogs);
      expect(auditLog).toMatchObject({
        userId: "legacy-target",
        impersonatedBy: "legacy-operator",
        sessionId: "legacy-session",
      });
      expect(await db.select().from(schema.sysSessions)).toEqual([]);
      expect(await db.select().from(schema.sysPasswordResetTokens)).toEqual([]);

      const retiredTables = await db.execute(sql`
        SELECT
          to_regclass('public."user"') AS legacy_user,
          to_regclass('public.session') AS legacy_session,
          to_regclass('public.account') AS legacy_account,
          to_regclass('public.verification') AS legacy_verification
      `);
      expect(retiredTables.rows).toEqual([
        {
          legacy_user: null,
          legacy_session: null,
          legacy_account: null,
          legacy_verification: null,
        },
      ]);
    } finally {
      await legacyPool.end();
    }
  });

  it("enforces Session and password reset token ownership and cascades authentication records", async () => {
    await runDatabaseMigrations(databaseUrl);
    const pool = createDbPool(databaseUrl, { max: 1 });
    const db = createDb(pool);
    try {
      await db.insert(schema.sysUsers).values(
        ["cascade-operator", "cascade-target"].map((username) => ({
          id: username,
          username,
          name: username,
          email: `${username}@example.test`,
          passwordHash: "unused-test-password-hash",
        })),
      );
      const expiresAt = new Date(Date.now() + 60_000);
      const operatorSession = {
        id: "operator-session",
        userId: "cascade-operator",
        tokenHash: "a".repeat(64),
        expiresAt,
      };
      const impersonation = {
        id: "impersonation-session",
        userId: "cascade-target",
        impersonatedBy: "cascade-operator",
        impersonatorSessionId: operatorSession.id,
        tokenHash: "b".repeat(64),
        expiresAt,
      };
      await db.insert(schema.sysSessions).values(operatorSession);

      await expect(
        db.insert(schema.sysSessions).values({ ...impersonation, impersonatedBy: "missing" }),
      ).rejects.toMatchObject({
        cause: { code: "23503", constraint: "sys_sessions_impersonated_by_sys_users_id_fk" },
      });
      await expect(
        db
          .insert(schema.sysSessions)
          .values({ ...impersonation, impersonatorSessionId: "missing" }),
      ).rejects.toMatchObject({
        cause: {
          code: "23503",
          constraint: "sys_sessions_impersonator_session_id_sys_sessions_id_fk",
        },
      });
      await expect(
        db.insert(schema.sysSessions).values({ ...operatorSession, id: "duplicate-digest" }),
      ).rejects.toMatchObject({ cause: { code: "23505" } });
      await db.insert(schema.sysSessions).values(impersonation);

      const passwordReset = {
        id: "reset-token",
        userId: "cascade-target",
        tokenHash: "c".repeat(64),
        expiresAt,
      };
      await expect(
        db.insert(schema.sysPasswordResetTokens).values({ ...passwordReset, userId: "missing" }),
      ).rejects.toMatchObject({ cause: { code: "23503" } });
      await db.insert(schema.sysPasswordResetTokens).values(passwordReset);
      await expect(
        db
          .insert(schema.sysPasswordResetTokens)
          .values({ ...passwordReset, id: "duplicate-reset" }),
      ).rejects.toMatchObject({ cause: { code: "23505" } });

      await db.delete(schema.sysSessions).where(eq(schema.sysSessions.id, operatorSession.id));
      expect(await db.select().from(schema.sysSessions)).toEqual([]);

      await db.delete(schema.sysUsers).where(eq(schema.sysUsers.id, passwordReset.userId));
      expect(await db.select().from(schema.sysPasswordResetTokens)).toEqual([]);
    } finally {
      await pool.end();
    }
  });

  it("executes standalone migrate-cli without drizzle-kit and fails fast with exit code 1 when DATABASE_URL is missing", async () => {
    const pkgDir = resolve(import.meta.dirname, "../..");
    const builtCli = resolve(pkgDir, "dist/migrate-cli.js");
    const tsxBin = resolve(pkgDir, "../../node_modules/tsx/dist/cli.mjs");

    const cliArgs = existsSync(builtCli)
      ? [builtCli]
      : [tsxBin, resolve(pkgDir, "src/migrate-cli.ts")];

    const successRun = await runNodeScript(cliArgs, { DATABASE_URL: databaseUrl }, pkgDir);
    expect(successRun.code).toBe(0);
    expect(successRun.stdout).toContain('"Database migrations applied successfully"');

    // Run from a directory without .env so missing DATABASE_URL fails cleanly
    const missingEnvRun = await runNodeScript(cliArgs, { DATABASE_URL: "" }, "/tmp");
    expect(missingEnvRun.code).toBe(1);
    expect(missingEnvRun.stderr).toContain("DATABASE_URL is required");
  });

  it("aborts fast with lock_timeout when another session holds the migration advisory lock", async () => {
    const blockerPool = createDbPool(databaseUrl, { max: 1 });
    const blocker = await blockerPool.connect();
    try {
      await blocker.query("SELECT pg_advisory_lock($1)", [MIGRATION_ADVISORY_LOCK_KEY]);
      await expect(
        runDatabaseMigrations(databaseUrl, { lockTimeoutMs: 150 }),
      ).rejects.toMatchObject({ code: "55P03" });
    } finally {
      await blocker
        .query("SELECT pg_advisory_unlock($1)", [MIGRATION_ADVISORY_LOCK_KEY])
        .catch(() => undefined);
      blocker.release();
      await blockerPool.end();
    }
  });

  it("recovers cleanly from failed concurrent unique index builds (username, email, Department path) without leaving invalid indexes or dropping legacy constraints early", async () => {
    const adminPool = createDbPool(databaseUrl, { max: 1 });
    try {
      await adminPool.query("CREATE DATABASE retry_unique_upgrade");
    } finally {
      await adminPool.end();
    }

    const upgradeUrl = new URL(databaseUrl);
    upgradeUrl.pathname = "/retry_unique_upgrade";
    const pool = createDbPool(upgradeUrl.href, { max: 2 });
    const db = createDb(pool);

    try {
      await migrateTestDatabaseThrough(db, 24);
      // Seed three distinct legacy conflicts: case-insensitive username, case-insensitive email, and duplicate Department path.
      await pool.query(`
        INSERT INTO sys_departments (name, path) VALUES ('Root', '1');
        INSERT INTO sys_departments (parent_id, name, path)
        SELECT id, 'Child A', '1.2' FROM sys_departments WHERE path = '1';
        INSERT INTO sys_departments (parent_id, name, path)
        SELECT id, 'Child B', '1.2' FROM sys_departments WHERE path = '1';
        INSERT INTO sys_users (id, name, email, username, password_hash)
        VALUES
          ('u-alpha-upper', 'Alpha Upper', 'alpha1@example.test', 'Alpha', 'hash'),
          ('u-alpha-lower', 'Alpha Lower', 'alpha2@example.test', 'alpha', 'hash'),
          ('u-email-upper', 'Email Upper', 'Shared@Example.Test', 'email_upper', 'hash'),
          ('u-email-lower', 'Email Lower', 'shared@example.test', 'email_lower', 'hash');
      `);

      // 1. First migration attempt fails on case-insensitive username duplicate (23505).
      await expect(runDatabaseMigrations(upgradeUrl.href)).rejects.toMatchObject({
        cause: { code: "23505", constraint: "sys_users_active_username_uidx" },
      });

      // Legacy unique constraints must STILL be intact while 0026 has not succeeded!
      await expect(
        pool.query(
          `INSERT INTO sys_users (id, name, email, username, password_hash)
           VALUES ('u-exact-dup', 'Exact Dup', 'exact@example.test', 'Alpha', 'hash')`,
        ),
      ).rejects.toMatchObject({ code: "23505", constraint: "sys_users_username_unique" });

      // 2. Operator resolves username duplicate; retry fails next on case-insensitive email duplicate.
      await pool.query(`UPDATE sys_users SET username = 'beta' WHERE id = 'u-alpha-lower'`);
      await expect(runDatabaseMigrations(upgradeUrl.href)).rejects.toMatchObject({
        cause: { code: "23505", constraint: "sys_users_active_email_uidx" },
      });

      // 3. Operator resolves email duplicate; retry fails next on duplicate Department path.
      await pool.query(
        `UPDATE sys_users SET email = 'unique_email@example.test' WHERE id = 'u-email-lower'`,
      );
      await expect(runDatabaseMigrations(upgradeUrl.href)).rejects.toMatchObject({
        cause: { code: "23505", constraint: "sys_departments_path_uidx" },
      });

      // 4. Operator resolves Department path duplicate; retry cleans invalid index remnants and finishes cleanly.
      await pool.query(`UPDATE sys_departments SET path = '1.3' WHERE name = 'Child B'`);
      await runDatabaseMigrations(upgradeUrl.href);

      // Verify all three unique indexes are valid & ready and actively enforce uniqueness.
      const indexStates = await pool.query<{
        relname: string;
        indisvalid: boolean;
        indisready: boolean;
      }>(
        `SELECT c.relname, i.indisvalid, i.indisready
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND c.relname = ANY($1::text[])
         ORDER BY c.relname`,
        [
          [
            "sys_departments_path_uidx",
            "sys_users_active_email_uidx",
            "sys_users_active_username_uidx",
          ],
        ],
      );
      expect(indexStates.rows).toEqual([
        { relname: "sys_departments_path_uidx", indisvalid: true, indisready: true },
        { relname: "sys_users_active_email_uidx", indisvalid: true, indisready: true },
        { relname: "sys_users_active_username_uidx", indisvalid: true, indisready: true },
      ]);

      await expect(
        pool.query(
          `INSERT INTO sys_users (id, name, email, username, password_hash)
           VALUES ('u-dup-ci-user', 'Dup User', 'new1@example.test', 'ALPHA', 'hash')`,
        ),
      ).rejects.toMatchObject({ code: "23505", constraint: "sys_users_active_username_uidx" });

      await expect(
        pool.query(
          `INSERT INTO sys_users (id, name, email, username, password_hash)
           VALUES ('u-dup-ci-email', 'Dup Email', 'SHARED@EXAMPLE.TEST', 'new_user', 'hash')`,
        ),
      ).rejects.toMatchObject({ code: "23505", constraint: "sys_users_active_email_uidx" });

      await expect(
        pool.query(
          `INSERT INTO sys_departments (parent_id, name, path)
           SELECT id, 'Dup Child', '1.2' FROM sys_departments WHERE path = '1'`,
        ),
      ).rejects.toMatchObject({ code: "23505", constraint: "sys_departments_path_uidx" });
    } finally {
      await pool.end();
    }
  });

  it("keeps reads on sys_users unblocked when another transaction holds a read lock on sys_login_logs during 0024 upgrade", async () => {
    const adminPool = createDbPool(databaseUrl, { max: 1 });
    try {
      await adminPool.query("CREATE DATABASE concurrent_lock_isolation");
    } finally {
      await adminPool.end();
    }

    const isolatedUrl = new URL(databaseUrl);
    isolatedUrl.pathname = "/concurrent_lock_isolation";
    const pool = createDbPool(isolatedUrl.href, { max: 4 });
    const db = createDb(pool);

    try {
      await migrateTestDatabaseThrough(db, 24);
      await pool.query(`
        INSERT INTO sys_users (id, name, email, username, password_hash)
        VALUES ('u-read-check', 'Read Check', 'read@example.test', 'read_check', 'hash');
        INSERT INTO sys_login_logs (username, ip, status)
        VALUES ('read_check', '198.51.100.1', 'success');
      `);

      const readerOnLogs = await pool.connect();
      const readerOnUsers = await pool.connect();
      try {
        await readerOnLogs.query("BEGIN");
        await readerOnLogs.query("SELECT id FROM sys_login_logs LIMIT 1");

        const migrationPromise = runDatabaseMigrations(isolatedUrl.href, {
          lockTimeoutMs: 15_000,
          statementTimeoutMs: 30_000,
        });

        // Wait briefly until migration is waiting on sys_login_logs, then verify sys_users reads never block.
        for (let i = 0; i < 20; i += 1) {
          const waitCheck = await readerOnUsers.query<{ waiting: string }>(
            `SELECT count(*)::text AS waiting
             FROM pg_stat_activity
             WHERE datname = 'concurrent_lock_isolation'
               AND wait_event_type = 'Lock'`,
          );
          if (Number(waitCheck.rows[0]?.waiting ?? 0) > 0) {
            break;
          }
          await delay(25);
        }

        await readerOnUsers.query("BEGIN");
        await readerOnUsers.query("SET LOCAL lock_timeout = '200ms'");
        const userRead = await readerOnUsers.query<{ id: string }>(
          "SELECT id FROM sys_users LIMIT 1",
        );
        await readerOnUsers.query("COMMIT");
        expect(userRead.rows).toEqual([{ id: "u-read-check" }]);

        await readerOnLogs.query("COMMIT");
        await migrationPromise;
      } finally {
        await readerOnLogs.query("ROLLBACK").catch(() => undefined);
        await readerOnUsers.query("ROLLBACK").catch(() => undefined);
        readerOnLogs.release();
        readerOnUsers.release();
      }
    } finally {
      await pool.end();
    }
  });

  it("aborts without dropping legacy unique constraints when a pre-existing same-name index has a non-unique or mismatched definition", async () => {
    const adminPool = createDbPool(databaseUrl, { max: 1 });
    try {
      await adminPool.query("CREATE DATABASE mismatched_index_upgrade");
    } finally {
      await adminPool.end();
    }

    const upgradeUrl = new URL(databaseUrl);
    upgradeUrl.pathname = "/mismatched_index_upgrade";
    const pool = createDbPool(upgradeUrl.href, { max: 2 });
    const db = createDb(pool);

    try {
      await migrateTestDatabaseThrough(db, 24);
      await pool.query(`
        INSERT INTO sys_users (id, name, email, username, password_hash)
        VALUES ('u-lee-1', 'Lee', 'lee1@example.test', 'Lee', 'hash');
        CREATE INDEX sys_users_active_username_uidx ON sys_users (lower(username));
      `);

      // 1. Pre-existing non-unique index with same name must abort migration and keep legacy constraint intact.
      await expect(runDatabaseMigrations(upgradeUrl.href)).rejects.toThrow(
        /conflicts with required migration definition.*uniqueness mismatch/i,
      );
      await expect(
        pool.query(
          `INSERT INTO sys_users (id, name, email, username, password_hash)
           VALUES ('u-lee-dup', 'Lee Dup', 'lee2@example.test', 'Lee', 'hash')`,
        ),
      ).rejects.toMatchObject({ code: "23505", constraint: "sys_users_username_unique" });

      // 2. Replace with a unique index that is missing the required WHERE (deleted_at IS NULL) predicate -> still aborts!
      await pool.query(`
        DROP INDEX sys_users_active_username_uidx;
        CREATE UNIQUE INDEX sys_users_active_username_uidx ON sys_users (lower(username));
      `);
      await expect(runDatabaseMigrations(upgradeUrl.href)).rejects.toThrow(
        /conflicts with required migration definition.*predicate mismatch/i,
      );
      await expect(
        pool.query(
          `INSERT INTO sys_users (id, name, email, username, password_hash)
           VALUES ('u-lee-dup-2', 'Lee Dup 2', 'lee3@example.test', 'Lee', 'hash')`,
        ),
      ).rejects.toMatchObject({ code: "23505", constraint: "sys_users_username_unique" });

      // 3. Once operator drops the conflicting custom index, upgrade succeeds and active uniqueness is enforced.
      await pool.query(`DROP INDEX sys_users_active_username_uidx`);
      await runDatabaseMigrations(upgradeUrl.href);

      await expect(
        pool.query(
          `INSERT INTO sys_users (id, name, email, username, password_hash)
           VALUES ('u-lee-dup-3', 'Lee Dup 3', 'lee4@example.test', 'lee', 'hash')`,
        ),
      ).rejects.toMatchObject({ code: "23505", constraint: "sys_users_active_username_uidx" });
    } finally {
      await pool.end();
    }
  });

  it("rejects a pre-existing same-name index with a different access method (HASH vs btree) without recording the migration", async () => {
    const adminPool = createDbPool(databaseUrl, { max: 1 });
    try {
      await adminPool.query("CREATE DATABASE hash_index_mismatch_upgrade");
    } finally {
      await adminPool.end();
    }

    const upgradeUrl = new URL(databaseUrl);
    upgradeUrl.pathname = "/hash_index_mismatch_upgrade";
    const pool = createDbPool(upgradeUrl.href, { max: 2 });
    const db = createDb(pool);

    try {
      await migrateTestDatabaseThrough(db, 24);
      // 0025 adds deleted_at; simulate an operator creating a HASH index of the same name before 0026.
      await migrateTestDatabaseThrough(db, 25);
      await pool.query(
        `CREATE INDEX sys_users_deleted_at_idx ON sys_users USING hash (deleted_at)`,
      );

      const beforeCount = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations`,
      );
      await expect(runDatabaseMigrations(upgradeUrl.href)).rejects.toThrow(
        /conflicts with required migration definition.*access method mismatch/i,
      );
      const afterFailCount = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM drizzle.__drizzle_migrations`,
      );
      expect(afterFailCount.rows[0]?.count).toBe(beforeCount.rows[0]?.count);

      // After dropping the conflicting HASH index, migration builds the expected B-tree index and records completion.
      await pool.query(`DROP INDEX sys_users_deleted_at_idx`);
      await runDatabaseMigrations(upgradeUrl.href);

      const accessMethod = await pool.query<{ amname: string }>(
        `SELECT am.amname
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_am am ON am.oid = c.relam
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relname = 'sys_users_deleted_at_idx'`,
      );
      expect(accessMethod.rows).toEqual([{ amname: "btree" }]);
    } finally {
      await pool.end();
    }
  });

  it("registers configured ADR-0013 Export Job biz_types before NOT VALID FK creation on 0024->0028 upgrade and retries while rejecting unknown types", async () => {
    const adminPool = createDbPool(databaseUrl, { max: 1 });
    try {
      await adminPool.query("CREATE DATABASE custom_export_biz_type_upgrade");
    } finally {
      await adminPool.end();
    }

    const upgradeUrl = new URL(databaseUrl);
    upgradeUrl.pathname = "/custom_export_biz_type_upgrade";
    const pool = createDbPool(upgradeUrl.href, { max: 2 });
    const db = createDb(pool);

    try {
      await migrateTestDatabaseThrough(db, 24);
      await pool.query(`
        INSERT INTO sys_users (id, name, email, username, password_hash)
        VALUES ('u-export-owner', 'Export Owner', 'export@example.test', 'export_owner', 'hash');
        INSERT INTO sys_export_jobs (biz_type, file_name, created_by)
        VALUES
          ('projects', 'legacy-projects.xlsx', 'u-export-owner'),
          ('salesReports', 'legacy-sales-reports.xlsx', 'u-export-owner'),
          ('sales.v2', 'legacy-sales-v2.xlsx', 'u-export-owner');
        INSERT INTO sys_export_jobs (biz_type, file_name, created_by)
        VALUES ('bad_legacy', 'bad-legacy.xlsx', 'u-export-owner');
      `);

      const customTypes = ["projects", "salesReports", "sales.v2"];

      // 1. Even if VALIDATE CONSTRAINT fails due to an unregistered historical row, configured ADR-0013
      // types (including mixed-case and dotted codes) were already seeded BEFORE ADD CONSTRAINT ... NOT VALID,
      // so live inserts for all configured custom types stay writable!
      await expect(
        runDatabaseMigrations(upgradeUrl.href, { exportBizTypes: customTypes }),
      ).rejects.toMatchObject({
        cause: {
          code: "23503",
          constraint: "sys_export_jobs_biz_type_sys_export_biz_types_code_fk",
        },
      });

      for (const code of customTypes) {
        await pool.query(
          `INSERT INTO sys_export_jobs (biz_type, file_name, created_by)
           VALUES ($1, $2, 'u-export-owner')`,
          [code, `during-upgrade-${code}.xlsx`],
        );
      }
      await expect(
        pool.query(
          `INSERT INTO sys_export_jobs (biz_type, file_name, created_by)
           VALUES ('unregistered', 'during-upgrade-bad.xlsx', 'u-export-owner')`,
        ),
      ).rejects.toMatchObject({
        code: "23503",
        constraint: "sys_export_jobs_biz_type_sys_export_biz_types_code_fk",
      });

      // 2. Remove the invalid historical row and retry -> upgrade completes cleanly and retains all configured rows.
      await pool.query(`DELETE FROM sys_export_jobs WHERE biz_type = 'bad_legacy'`);
      await runDatabaseMigrations(upgradeUrl.href, { exportBizTypes: customTypes });

      const retained = await pool.query<{ biz_type: string; file_name: string }>(
        `SELECT biz_type, file_name FROM sys_export_jobs ORDER BY id`,
      );
      expect(retained.rows).toEqual([
        { biz_type: "projects", file_name: "legacy-projects.xlsx" },
        { biz_type: "salesReports", file_name: "legacy-sales-reports.xlsx" },
        { biz_type: "sales.v2", file_name: "legacy-sales-v2.xlsx" },
        { biz_type: "projects", file_name: "during-upgrade-projects.xlsx" },
        { biz_type: "salesReports", file_name: "during-upgrade-salesReports.xlsx" },
        { biz_type: "sales.v2", file_name: "during-upgrade-sales.v2.xlsx" },
      ]);

      // Unregistered biz_types remain strictly rejected by the database FK constraint.
      await expect(
        pool.query(
          `INSERT INTO sys_export_jobs (biz_type, file_name, created_by)
           VALUES ('unregistered', 'bad.xlsx', 'u-export-owner')`,
        ),
      ).rejects.toMatchObject({
        code: "23503",
        constraint: "sys_export_jobs_biz_type_sys_export_biz_types_code_fk",
      });
    } finally {
      await pool.end();
    }
  });

  it("upgrades 0024->0028 without starving Login Log/Session reads, unifies all IP columns to text, preserves historical IPs, and validates new writes", async () => {
    const adminPool = createDbPool(databaseUrl, { max: 1 });
    try {
      await adminPool.query("CREATE DATABASE rolling_ip_upgrade");
    } finally {
      await adminPool.end();
    }

    const upgradeUrl = new URL(databaseUrl);
    upgradeUrl.pathname = "/rolling_ip_upgrade";
    const pool = createDbPool(upgradeUrl.href, { max: 5 });
    const db = createDb(pool);

    try {
      await migrateTestDatabaseThrough(db, 24);
      await pool.query(`
        INSERT INTO sys_users (id, name, email, username, password_hash)
        VALUES ('u-ip-check', 'IP User', 'ip@example.test', 'ip_user', 'hash');
        INSERT INTO sys_audit_logs (user_id, action, method, path, duration_ms, status_code, ip)
        VALUES ('u-ip-check', 'system:user:list', 'GET', '/api/users', 12, 200, '192.168.42.6'::inet);
        INSERT INTO sys_login_logs (username, user_id, status, ip)
        VALUES
          ('ip_user', 'u-ip-check', 'success', '192.168.42.7'),
          ('ip_user', 'u-ip-check', 'failure', 'proxy:non-inet');
        INSERT INTO sys_sessions (id, token_hash, user_id, expires_at, ip_address)
        VALUES
          ('sess-valid-ip', 'hash-valid', 'u-ip-check', now() + interval '1 day', '192.168.42.8'),
          ('sess-bad-ip', 'hash-bad', 'u-ip-check', now() + interval '1 day', 'unknown-proxy');
      `);

      const filenodesBefore = await pool.query<{ relname: string; relfilenode: string }>(
        `SELECT relname, relfilenode::text AS relfilenode
         FROM pg_class
         WHERE relname IN ('sys_login_logs', 'sys_sessions')
         ORDER BY relname`,
      );

      // Connection A holds an open read transaction across BOTH sys_login_logs and sys_sessions while B runs
      // runDatabaseMigrations(). Wait until pg_locks observes B requesting AccessExclusiveLock on sys_login_logs
      // (ADD CONSTRAINT sys_login_logs_status_chk ... NOT VALID), then verify Connection C (lock_timeout=450ms)
      // completes legacy Login Log ILIKE and Session lookups without 55P03 starvation!
      const readerA = await pool.connect();
      const readerC = await pool.connect();
      const lockMonitor = await pool.connect();
      try {
        await readerA.query("BEGIN");
        await readerA.query("SELECT id FROM sys_login_logs LIMIT 1");
        await readerA.query("SELECT id FROM sys_sessions LIMIT 1");

        const migrationPromise = runDatabaseMigrations(upgradeUrl.href, {
          lockTimeoutMs: 15_000,
          statementTimeoutMs: 30_000,
        });

        // Wait until B enters the AccessExclusiveLock wait on sys_login_logs.
        const monitorDeadline = Date.now() + 10_000;
        let sawLockWait = false;
        while (Date.now() < monitorDeadline) {
          const waitRows = await lockMonitor.query<{ pid: number }>(
            `SELECT l.pid
             FROM pg_locks l
             JOIN pg_class c ON c.oid = l.relation
             WHERE c.relname = 'sys_login_logs'
               AND l.mode = 'AccessExclusiveLock'
               AND NOT l.granted`,
          );
          if (waitRows.rows.length > 0) {
            sawLockWait = true;
            break;
          }
          await delay(10);
        }
        expect(sawLockWait).toBe(true);

        // Concurrent reader C with lock_timeout=450ms must NOT starve behind B's short-attempt lock retries.
        await readerC.query("BEGIN");
        await readerC.query("SET LOCAL lock_timeout = '450ms'");
        const concurrentLoginRow = await readerC.query<{ ip: string }>(
          `SELECT ip FROM sys_login_logs WHERE ip ILIKE '%192.168.42%'`,
        );
        const concurrentSessionRow = await readerC.query<{ id: string; ip_address: string }>(
          `SELECT id, ip_address FROM sys_sessions WHERE token_hash = 'hash-valid'`,
        );
        await readerC.query("COMMIT");
        expect(concurrentLoginRow.rows).toEqual([{ ip: "192.168.42.7" }]);
        expect(concurrentSessionRow.rows).toEqual([
          { id: "sess-valid-ip", ip_address: "192.168.42.8" },
        ]);

        // Release A so B's retry acquires the brief lock and finishes migration cleanly.
        await readerA.query("COMMIT");
        await migrationPromise;
      } finally {
        await readerA.query("ROLLBACK").catch(() => undefined);
        await readerC.query("ROLLBACK").catch(() => undefined);
        readerA.release();
        readerC.release();
        lockMonitor.release();
      }

      // Neither sys_login_logs nor sys_sessions underwent a table rewrite (pg_relation_filenode unchanged).
      const filenodesAfter = await pool.query<{ relname: string; relfilenode: string }>(
        `SELECT relname, relfilenode::text AS relfilenode
         FROM pg_class
         WHERE relname IN ('sys_login_logs', 'sys_sessions')
         ORDER BY relname`,
      );
      expect(filenodesAfter.rows).toEqual(filenodesBefore.rows);

      // All three IP columns are unified to `text` across sys_audit_logs, sys_login_logs, and sys_sessions.
      const ipTypes = await pool.query<{
        table_name: string;
        column_name: string;
        udt_name: string;
      }>(
        `SELECT table_name, column_name, udt_name
         FROM information_schema.columns
         WHERE table_schema = 'public'
           AND (
             (table_name = 'sys_audit_logs' AND column_name = 'ip')
             OR (table_name = 'sys_login_logs' AND column_name = 'ip')
             OR (table_name = 'sys_sessions' AND column_name = 'ip_address')
           )
         ORDER BY table_name`,
      );
      expect(ipTypes.rows).toEqual([
        { table_name: "sys_audit_logs", column_name: "ip", udt_name: "text" },
        { table_name: "sys_login_logs", column_name: "ip", udt_name: "text" },
        { table_name: "sys_sessions", column_name: "ip_address", udt_name: "text" },
      ]);

      // No custom compatibility operator public.~~*(inet, text) is installed.
      const customOp = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM pg_operator o
         JOIN pg_namespace n ON n.oid = o.oprnamespace
         WHERE n.nspname = 'public' AND o.oprname = '~~*'`,
      );
      expect(customOp.rows[0]?.count).toBe("0");

      // All historical IP values (valid & legacy non-inet) are preserved across all three tables.
      const preservedAuditIps = await pool.query<{ ip: string | null }>(
        `SELECT ip FROM sys_audit_logs ORDER BY id`,
      );
      expect(preservedAuditIps.rows).toEqual([{ ip: "192.168.42.6" }]);

      const preservedLoginIps = await pool.query<{ ip: string | null }>(
        `SELECT ip FROM sys_login_logs ORDER BY id`,
      );
      expect(preservedLoginIps.rows).toEqual([{ ip: "192.168.42.7" }, { ip: "proxy:non-inet" }]);

      const legacyLoginIlike = await pool.query<{ ip: string }>(
        `SELECT ip FROM sys_login_logs WHERE ip ILIKE $1 ESCAPE '\\'`,
        ["%192.168.42%"],
      );
      expect(legacyLoginIlike.rows).toEqual([{ ip: "192.168.42.7" }]);

      const legacySessionIlike = await pool.query<{ ip_address: string }>(
        `SELECT ip_address FROM sys_sessions WHERE ip_address ILIKE $1 ESCAPE '\\'`,
        ["%192.168.42%"],
      );
      expect(legacySessionIlike.rows).toEqual([{ ip_address: "192.168.42.8" }]);

      // Sliding session renewal on a legacy row with unchanged ip_address succeeds.
      await pool.query(
        `UPDATE sys_sessions SET expires_at = now() + interval '2 days' WHERE id = 'sess-bad-ip'`,
      );

      // New writes with invalid non-inet IPs are strictly rejected with 22P02 across all three tables.
      await expect(
        pool.query(
          `INSERT INTO sys_audit_logs (user_id, action, method, path, duration_ms, status_code, ip)
           VALUES ('u-ip-check', 'system:user:list', 'GET', '/api/users', 10, 200, 'not-an-ip')`,
        ),
      ).rejects.toMatchObject({ code: "22P02" });
      await expect(
        pool.query(
          `INSERT INTO sys_login_logs (username, user_id, status, ip)
           VALUES ('ip_user', 'u-ip-check', 'success', 'not-an-ip')`,
        ),
      ).rejects.toMatchObject({ code: "22P02" });
      await expect(
        pool.query(
          `INSERT INTO sys_sessions (id, token_hash, user_id, expires_at, ip_address)
           VALUES ('sess-invalid-new', 'hash-invalid-new', 'u-ip-check', now() + interval '1 day', 'not-an-ip')`,
        ),
      ).rejects.toMatchObject({ code: "22P02" });
    } finally {
      await pool.end();
    }
  });
});
