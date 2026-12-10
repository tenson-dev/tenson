import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createDb, createDbPool, type Database, runDatabaseMigrations } from "./index";
import { resolveMigrationsFolder } from "./migrate";
import * as schema from "./schema";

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

async function migrateLegacyAuthSchema(db: Database) {
  const source = resolveMigrationsFolder();
  const journal = JSON.parse(await readFile(join(source, "meta", "_journal.json"), "utf8")) as {
    entries: { idx: number; tag: string }[];
  };
  const entries = journal.entries.filter(({ idx }) => idx < 17);
  const folder = await mkdtemp(join(tmpdir(), "tanstack-auth-migration-"));
  try {
    await mkdir(join(folder, "meta"));
    await Promise.all([
      writeFile(join(folder, "meta", "_journal.json"), JSON.stringify({ ...journal, entries })),
      ...entries.map(({ tag }) => copyFile(join(source, `${tag}.sql`), join(folder, `${tag}.sql`))),
    ]);
    await migrate(db, { migrationsFolder: folder });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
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
      runDatabaseMigrations(databaseUrl),
      runDatabaseMigrations(databaseUrl),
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
      await migrateLegacyAuthSchema(db);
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
    const pkgDir = resolve(import.meta.dirname, "..");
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
});
