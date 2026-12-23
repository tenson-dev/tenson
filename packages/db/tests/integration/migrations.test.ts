import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
  createDb,
  createDbPool,
  MIGRATION_ADVISORY_LOCK_KEY,
  runDatabaseMigrations,
  schema,
} from "@tenson/db";
import { migrateTestDatabaseThrough } from "@tenson/db/testing";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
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

describe("@tenson/db standalone production migration CLI", () => {
  let pgContainer: Awaited<ReturnType<PostgreSqlContainer["start"]>>;
  let databaseUrl: string;

  beforeAll(async () => {
    pgContainer = await new PostgreSqlContainer("pgvector/pgvector:pg17").start();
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

  it("defaults Agent Definition delegation to empty and enforces both limits", async () => {
    await runDatabaseMigrations(databaseUrl);
    const pool = createDbPool(databaseUrl, { max: 1 });
    try {
      const { rows } = await pool.query(
        "INSERT INTO agent_definitions (slug, name, tools) VALUES ('report', 'Report', '{}') RETURNING delegate_agent_slugs, max_delegation_depth, max_delegations_per_run",
      );
      expect(rows).toEqual([
        { delegate_agent_slugs: [], max_delegation_depth: 2, max_delegations_per_run: 5 },
      ]);
      for (const [depth, count] of [
        [0, 1],
        [6, 1],
        [1, 0],
        [1, 21],
      ]) {
        await expect(
          pool.query(
            "UPDATE agent_definitions SET max_delegation_depth=$1, max_delegations_per_run=$2 WHERE slug='report'",
            [depth, count],
          ),
        ).rejects.toMatchObject({ code: "23514" });
      }
    } finally {
      await pool.end();
    }
  });

  it("installs vector and indexes both search representations of Knowledge Chunks", async () => {
    await runDatabaseMigrations(databaseUrl);
    const pool = createDbPool(databaseUrl, { max: 1 });
    try {
      const { rows } = await pool.query(
        "SELECT indexdef FROM pg_indexes WHERE tablename = 'agent_knowledge_chunks'",
      );
      expect(rows).toEqual(
        expect.arrayContaining([
          { indexdef: expect.stringContaining("USING gin") },
          { indexdef: expect.stringContaining("USING hnsw") },
        ]),
      );
      expect((await pool.query("SELECT vector_dims('[1,2,3]'::vector) AS dims")).rows).toEqual([
        { dims: 3 },
      ]);
    } finally {
      await pool.end();
    }
  });

  it("upgrades the develop database and enforces private Agent Automation ownership", async () => {
    const pool = createDbPool(databaseUrl, { max: 1 });
    try {
      await pool.query("CREATE DATABASE automation_upgrade");
    } finally {
      await pool.end();
    }
    const url = new URL("/automation_upgrade", databaseUrl);
    const upgrade = createDbPool(url.href, { max: 1 });
    const db = createDb(upgrade);
    try {
      await migrateTestDatabaseThrough(db, 35);
      await upgrade.query(`
        INSERT INTO sys_users (id, username, name, email, service_account)
        VALUES ('owner', 'owner', 'Owner', 'owner@example.test', false);
      `);
      await runDatabaseMigrations(url.href);
      expect((await upgrade.query("SELECT name FROM sys_users WHERE id='owner'")).rows).toEqual([
        { name: "Owner" },
      ]);
      const definitions = await upgrade.query(
        "SELECT slug, tools FROM agent_definitions WHERE is_builtin",
      );
      expect(definitions.rows).toEqual([
        {
          slug: "copilot",
          tools: expect.arrayContaining([
            "reviewDepartmentAudit",
            "listMyAutomations",
            "createMyAutomation",
            "updateMyAutomationStatus",
          ]),
        },
      ]);
      await upgrade.query(`
        INSERT INTO agent_definitions (slug, name, tools) VALUES ('reports','Reports','{}');
        INSERT INTO agent_automations (name, user_id, agent_slug, cron_expression, timezone, prompt, delivery)
        VALUES ('Daily', 'owner', 'reports', '0 9 * * *', 'UTC', 'Briefing',
          '{"notice":{"enabled":true,"title":"Report"},"email":{"enabled":true}}');
      `);
      await expect(
        upgrade.query("UPDATE agent_automations SET trigger_type='once'"),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        upgrade.query("UPDATE agent_automations SET approval_timeout_minutes=10081"),
      ).rejects.toMatchObject({ code: "23514" });
      const [rule] = await db.select().from(schema.agentAutomations);
      expect(rule).toMatchObject({
        userId: "owner",
        accessLevel: "confirm",
        triggerType: "cron",
        approvalTimeoutMinutes: 1440,
        consecutiveFailures: 0,
        carryLastResult: false,
      });
      await db
        .insert(schema.agentAutomationGrants)
        .values({ automationId: rule!.id, userId: "owner", toolName: "createNoticeDraft" });
      expect(rule?.delivery).toEqual({
        notice: { enabled: true, title: "Report" },
        email: { enabled: true },
      });
      await expect(
        upgrade.query("UPDATE agent_automations SET user_id = NULL"),
      ).rejects.toMatchObject({ code: "23502" });
      await upgrade.query("DELETE FROM sys_users WHERE id='owner'");
      expect(await db.$count(schema.agentAutomations)).toBe(0);
      expect(await db.$count(schema.agentAutomationGrants)).toBe(0);
    } finally {
      await upgrade.end();
    }
  });

  it("closes only fully resolved historical approval Runs at the last resolution", async () => {
    const admin = createDbPool(databaseUrl, { max: 1 });
    try {
      await admin.query("CREATE DATABASE approval_upgrade");
    } finally {
      await admin.end();
    }
    const url = new URL("/approval_upgrade", databaseUrl);
    const pool = createDbPool(url.href, { max: 1 });
    try {
      await migrateTestDatabaseThrough(createDb(pool), 36);
      await pool.query(`
        INSERT INTO sys_users (id, username, name, email) VALUES ('owner', 'owner', 'Owner', 'owner@example.test');
        INSERT INTO agent_threads (id, agent_id, user_id) VALUES ('chat', 'copilot', 'owner');
        INSERT INTO agent_runs (run_id, thread_id, status, started_at, finished_at) VALUES
          ('done', 'chat', 'interrupted', 1, NULL),
          ('partial', 'chat', 'interrupted', 1, NULL),
          ('expired', 'chat', 'aborted', 1, 9);
        INSERT INTO agent_interrupts (interrupt_id, thread_id, run_id, kind, status, requested_at, resolved_at, payload) VALUES
          ('a', 'chat', 'done', 'tool-approval', 'resolved', 2, 3, '{}'),
          ('b', 'chat', 'done', 'tool-approval', 'resolved', 2, 5, '{}'),
          ('c', 'chat', 'partial', 'tool-approval', 'resolved', 2, 4, '{}'),
          ('d', 'chat', 'partial', 'tool-approval', 'pending', 2, NULL, '{}'),
          ('e', 'chat', 'expired', 'tool-approval', 'cancelled', 2, 9, '{}');
      `);
      await runDatabaseMigrations(url.href);
      expect(
        (
          await pool.query(
            "SELECT run_id, status, finished_at::int FROM agent_runs ORDER BY run_id",
          )
        ).rows,
      ).toEqual([
        { run_id: "done", status: "completed", finished_at: 5 },
        { run_id: "expired", status: "aborted", finished_at: 9 },
        { run_id: "partial", status: "interrupted", finished_at: null },
      ]);
    } finally {
      await pool.end();
    }
  });

  it("enforces Model Assignment types, sampling and optional fallback after migration", async () => {
    const pool = createDbPool(databaseUrl, { max: 1 });
    try {
      await pool.query("CREATE DATABASE attachment_assignment_upgrade");
    } finally {
      await pool.end();
    }
    const url = new URL(databaseUrl);
    url.pathname = "/attachment_assignment_upgrade";
    const upgradePool = createDbPool(url.href, { max: 1 });
    const db = createDb(upgradePool);
    const assignments = schema.agentModelAssignments;
    try {
      await runDatabaseMigrations(url.href);
      await db.execute(sql`
        INSERT INTO agent_model_connections (id, name, provider, base_url, account_id, gateway_id)
          VALUES ('gateway', 'Gateway', 'custom', 'https://example.test/v1', '', '');
        INSERT INTO agent_models (id, connection_id, name, display_name, type, enabled, supports_vision)
          VALUES ('llm', 'gateway', 'llm', '', 'llm', true, false),
                 ('vlm', 'gateway', 'vlm', '', 'llm', true, true),
                 ('vectors', 'gateway', 'vectors', '', 'embedding', true, false),
                 ('speech', 'gateway', 'speech', '', 'asr', true, false);
        INSERT INTO agent_model_assignments (slot, model_id, api, reasoning_effort, sample_percent)
          VALUES ('chat', 'llm', 'responses', 'medium', NULL),
                 ('memory', 'llm', 'chat-completions', NULL, NULL),
                 ('memoryEmbedding', 'vectors', NULL, NULL, NULL),
                 ('evaluation', 'llm', 'responses', NULL, 10);
      `);
      expect(await db.select().from(assignments).orderBy(assignments.slot)).toEqual([
        {
          slot: "chat",
          modelId: "llm",
          api: "responses",
          reasoningEffort: "medium",
          fallbackModelIds: [],
          attemptTimeoutMs: null,
          samplePercent: null,
        },
        {
          slot: "evaluation",
          modelId: "llm",
          api: "responses",
          reasoningEffort: null,
          fallbackModelIds: [],
          attemptTimeoutMs: null,
          samplePercent: 10,
        },
        {
          slot: "memory",
          modelId: "llm",
          api: "chat-completions",
          reasoningEffort: null,
          fallbackModelIds: [],
          attemptTimeoutMs: null,
          samplePercent: null,
        },
        {
          slot: "memoryEmbedding",
          modelId: "vectors",
          api: null,
          reasoningEffort: null,
          fallbackModelIds: [],
          attemptTimeoutMs: null,
          samplePercent: null,
        },
      ]);
      expect(
        await db
          .select({
            id: schema.agentModels.id,
            type: schema.agentModels.type,
            supportsVision: schema.agentModels.supportsVision,
          })
          .from(schema.agentModels)
          .orderBy(schema.agentModels.id),
      ).toEqual([
        { id: "llm", type: "llm", supportsVision: false },
        { id: "speech", type: "asr", supportsVision: false },
        { id: "vectors", type: "embedding", supportsVision: false },
        { id: "vlm", type: "llm", supportsVision: true },
      ]);
      await expect(
        db.execute(sql`UPDATE agent_models SET type = 'vision' WHERE id = 'llm'`),
      ).rejects.toMatchObject({
        cause: { constraint: "agent_models_type_check" },
      });
      await expect(
        db.execute(sql`UPDATE agent_models SET supports_vision = true WHERE id = 'vectors'`),
      ).rejects.toMatchObject({
        cause: { constraint: "agent_models_vision_check" },
      });
      await db.execute(
        sql`UPDATE agent_models SET context_window = 4096, input_price_per_million = 0 WHERE id = 'llm'`,
      );
      for (const [field, value, constraint] of [
        ["context_window", 0, "agent_models_window_check"],
        ["input_price_per_million", -1, "agent_models_input_price_check"],
        ["output_price_per_million", -1, "agent_models_output_price_check"],
      ] as const) {
        await expect(
          db.execute(
            sql`UPDATE agent_models SET ${sql.identifier(field)} = ${value} WHERE id = 'llm'`,
          ),
        ).rejects.toMatchObject({ cause: { constraint } });
      }
      for (const [slot, percent] of [
        ["chat", 10],
        ["evaluation", null],
        ["evaluation", -1],
        ["evaluation", 101],
      ] as const) {
        await expect(
          db.execute(
            sql`UPDATE agent_model_assignments SET sample_percent = ${percent} WHERE slot = ${slot}`,
          ),
        ).rejects.toMatchObject({
          cause: { constraint: "agent_model_assignments_sample_percent_check" },
        });
      }
      const speech = { slot: "attachmentTranscription", modelId: "speech" } as const;
      for (const invalid of [{ api: "responses" }, { reasoningEffort: "low" }] as const) {
        await expect(
          db.insert(assignments).values({ ...speech, ...invalid }),
        ).rejects.toMatchObject({
          cause: { constraint: "agent_model_assignments_api_check" },
        });
      }
      for (const invalid of [{ fallbackModelIds: ["llm"] }, { attemptTimeoutMs: 1000 }]) {
        await expect(
          db.insert(assignments).values({ ...speech, ...invalid }),
        ).rejects.toMatchObject({
          cause: { constraint: "agent_model_assignments_fallback_check" },
        });
      }
      expect(await db.insert(assignments).values(speech).returning()).toEqual([
        {
          ...speech,
          api: null,
          reasoningEffort: null,
          samplePercent: null,
          fallbackModelIds: [],
          attemptTimeoutMs: null,
        },
      ]);
    } finally {
      await upgradePool.end();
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

  it("registers configured ADR-0013 Export Job biz_types (including commas and >128-char codes) via production CLI before NOT VALID FK creation and rejects unknown types", async () => {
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
    const longBizType = `export_${"a".repeat(122)}`;
    expect(longBizType.length).toBe(129);

    const pkgDir = resolve(import.meta.dirname, "../..");
    const builtCli = resolve(pkgDir, "dist/migrate-cli.js");
    const tsxBin = resolve(pkgDir, "../../node_modules/tsx/dist/cli.mjs");
    const cliArgs = existsSync(builtCli)
      ? [builtCli]
      : [tsxBin, resolve(pkgDir, "src/migrate-cli.ts")];

    try {
      await migrateTestDatabaseThrough(db, 24);
      await pool.query(
        `INSERT INTO sys_users (id, name, email, username, password_hash)
         VALUES ('u-export-owner', 'Export Owner', 'export@example.test', 'export_owner', 'hash')`,
      );
      await pool.query(
        `INSERT INTO sys_export_jobs (biz_type, file_name, created_by)
         VALUES
           ('sales,west', 'legacy-sales-west.xlsx', 'u-export-owner'),
           ($1, 'legacy-long-code.xlsx', 'u-export-owner'),
           ('salesReports', 'legacy-sales-reports.xlsx', 'u-export-owner'),
           ('sales.v2', 'legacy-sales-v2.xlsx', 'u-export-owner'),
           ('bad_legacy', 'bad-legacy.xlsx', 'u-export-owner')`,
        [longBizType],
      );

      const customTypes = ["sales,west", longBizType, "salesReports", "sales.v2"];

      // 1. Even if VALIDATE CONSTRAINT fails due to an unregistered historical row, configured ADR-0013
      // types (including comma-containing and 129-char codes) were already seeded BEFORE ADD CONSTRAINT ... NOT VALID,
      // so live inserts for all configured custom types stay writable!
      const failedCliRun = await runNodeScript(
        [...cliArgs, "--export-biz-type", "sales,west"],
        {
          DATABASE_URL: upgradeUrl.href,
          DB_MIGRATION_EXPORT_BIZ_TYPES: JSON.stringify([longBizType, "salesReports", "sales.v2"]),
        },
        pkgDir,
      );
      expect(failedCliRun.code).toBe(1);

      for (const code of customTypes) {
        await pool.query(
          `INSERT INTO sys_export_jobs (biz_type, file_name, created_by)
           VALUES ($1, $2, 'u-export-owner')`,
          [code, `during-upgrade-${code.slice(0, 16)}.xlsx`],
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

      // 2. Remove the invalid historical row and retry via production CLI -> upgrade completes cleanly and retains all configured rows.
      await pool.query(`DELETE FROM sys_export_jobs WHERE biz_type = 'bad_legacy'`);
      const retryCliRun = await runNodeScript(
        cliArgs,
        {
          DATABASE_URL: upgradeUrl.href,
          DB_MIGRATION_EXPORT_BIZ_TYPES: JSON.stringify(customTypes),
        },
        pkgDir,
      );
      expect(retryCliRun.code).toBe(0);
      expect(retryCliRun.stdout).toContain('"Database migrations applied successfully"');

      const retained = await pool.query<{ biz_type: string; file_name: string }>(
        `SELECT biz_type, file_name FROM sys_export_jobs ORDER BY id`,
      );
      expect(retained.rows).toEqual([
        { biz_type: "sales,west", file_name: "legacy-sales-west.xlsx" },
        { biz_type: longBizType, file_name: "legacy-long-code.xlsx" },
        { biz_type: "salesReports", file_name: "legacy-sales-reports.xlsx" },
        { biz_type: "sales.v2", file_name: "legacy-sales-v2.xlsx" },
        { biz_type: "sales,west", file_name: "during-upgrade-sales,west.xlsx" },
        {
          biz_type: longBizType,
          file_name: `during-upgrade-${longBizType.slice(0, 16)}.xlsx`,
        },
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

  it("supports zero-downtime 0024->0028 (expand) -> rollout -> 0029 (contract) IP upgrade without starving legacy Audit/Login/Session queries or rewriting tables", async () => {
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
        VALUES
          ('u-ip-check', 'system:user:list', 'GET', '/api/users', 12, 200, '192.168.42.6'::inet),
          ('u-ip-check', 'system:user:cidr', 'GET', '/api/users', 11, 200, '192.0.2.61/24'::inet),
          ('u-ip-check', 'system:user:v6', 'GET', '/api/users', 10, 200, '2001:db8::1'::inet);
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
         WHERE relname IN ('sys_audit_logs', 'sys_login_logs', 'sys_sessions')
         ORDER BY relname`,
      );

      // Phase 1 (expand: 0024 -> 0028): Connection A holds an open read transaction across sys_audit_logs,
      // sys_login_logs, and sys_sessions while B runs expand migrations. Concurrent reader C (lock_timeout=450ms)
      // completes legacy Audit Log host(ip) search, Login Log ILIKE, and Session lookups without 55P03 starvation.
      const readerA = await pool.connect();
      const readerC = await pool.connect();
      const lockMonitor = await pool.connect();
      try {
        await readerA.query("BEGIN");
        await readerA.query("SELECT id FROM sys_audit_logs LIMIT 1");
        await readerA.query("SELECT id FROM sys_login_logs LIMIT 1");
        await readerA.query("SELECT id FROM sys_sessions LIMIT 1");

        const expandPromise = runDatabaseMigrations(upgradeUrl.href, {
          phase: "expand",
          lockTimeoutMs: 15_000,
          statementTimeoutMs: 30_000,
        });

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

        await readerC.query("BEGIN");
        await readerC.query("SET LOCAL lock_timeout = '450ms'");
        const concurrentAuditRow = await readerC.query<{ ip: string }>(
          `SELECT host(ip) AS ip FROM sys_audit_logs WHERE host(ip) ILIKE '%192.168.42%'`,
        );
        const concurrentLoginRow = await readerC.query<{ ip: string }>(
          `SELECT ip FROM sys_login_logs WHERE ip ILIKE '%192.168.42%'`,
        );
        const concurrentSessionRow = await readerC.query<{ id: string; ip_address: string }>(
          `SELECT id, ip_address FROM sys_sessions WHERE token_hash = 'hash-valid'`,
        );
        await readerC.query("COMMIT");
        expect(concurrentAuditRow.rows).toEqual([{ ip: "192.168.42.6" }]);
        expect(concurrentLoginRow.rows).toEqual([{ ip: "192.168.42.7" }]);
        expect(concurrentSessionRow.rows).toEqual([
          { id: "sess-valid-ip", ip_address: "192.168.42.8" },
        ]);

        await readerA.query("COMMIT");
        await expandPromise;
      } finally {
        await readerA.query("ROLLBACK").catch(() => undefined);
        await readerC.query("ROLLBACK").catch(() => undefined);
        readerA.release();
        readerC.release();
        lockMonitor.release();
      }

      // Post-expand rolling window (old 0024 replicas + new replicas running side-by-side):
      // 1. Legacy Audit Log host(ip) search STILL succeeds while sys_audit_logs.ip remains inet.
      const legacyAuditAfterExpand = await pool.query<{ ip: string }>(
        `SELECT host(ip) AS ip FROM sys_audit_logs WHERE host(ip) ILIKE '%192.168.42%'`,
      );
      expect(legacyAuditAfterExpand.rows).toEqual([{ ip: "192.168.42.6" }]);

      // 2. New API Audit Log full-mask-normalized search returns identical results on 0028 (inet) and 0029 (text).
      const normalizedAuditExpr = `CASE WHEN ip::text LIKE '%:%' THEN regexp_replace(ip::text, '/128$', '') ELSE regexp_replace(ip::text, '/32$', '') END`;
      const newAuditCidrExpand = await pool.query<{ ip: string }>(
        `SELECT ip::text AS ip FROM sys_audit_logs WHERE ${normalizedAuditExpr} ILIKE '%192.0.2.61/24%'`,
      );
      expect(newAuditCidrExpand.rows).toEqual([{ ip: "192.0.2.61/24" }]);
      const newAuditSlash32Expand = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM sys_audit_logs WHERE ${normalizedAuditExpr} ILIKE '%/32%'`,
      );
      expect(newAuditSlash32Expand.rows[0]?.count).toBe("0");

      // 3. Old replicas forwarding RFC 4007 IPv6 zone IDs (including colon-containing alias fe80::1%eth0:1)
      // continue to write Session + Login Log cleanly.
      await pool.query(
        `INSERT INTO sys_login_logs (username, user_id, status, ip)
         VALUES
           ('ip_user', 'u-ip-check', 'success', 'fe80::1%eth0'),
           ('ip_user', 'u-ip-check', 'success', 'fe80::1%eth0:1')`,
      );
      await pool.query(
        `INSERT INTO sys_sessions (id, token_hash, user_id, expires_at, ip_address)
         VALUES
           ('sess-zone-ip', 'hash-zone', 'u-ip-check', now() + interval '1 day', 'fe80::1%eth0'),
           ('sess-zone-colon-ip', 'hash-zone-colon', 'u-ip-check', now() + interval '1 day', 'fe80::1%eth0:1')`,
      );

      // 4. Database triggers block creating a Session for OR hard-deleting an archived User during mixed-version rollout,
      // while legacy unique constraints stay intact until Contract (0029).
      await pool.query(
        `INSERT INTO sys_users (id, name, email, username, password_hash, deleted_at, banned)
         VALUES ('u-archived-check', 'Archived', 'archived@example.test', 'archived_check', 'hash', now(), true)`,
      );
      await expect(
        pool.query(
          `INSERT INTO sys_sessions (id, token_hash, user_id, expires_at)
           VALUES ('sess-archived-user', 'hash-archived-user', 'u-archived-check', now() + interval '1 day')`,
        ),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        pool.query(`DELETE FROM sys_users WHERE id = 'u-archived-check'`),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        pool.query(
          `INSERT INTO sys_users (id, name, email, username, password_hash)
           VALUES ('u-archived-reuse-early', 'Early Reuse', 'other@example.test', 'archived_check', 'hash')`,
        ),
      ).rejects.toMatchObject({ code: "23505", constraint: "sys_users_username_unique" });

      // Phase 2 (contract: 0029 after old replicas drain): online batched column swap unifies sys_audit_logs.ip to text.
      await runDatabaseMigrations(upgradeUrl.href, {
        phase: "contract",
        lockTimeoutMs: 15_000,
        statementTimeoutMs: 30_000,
      });

      // None of the three tables underwent a table rewrite (pg_relation_filenode unchanged).
      const filenodesAfter = await pool.query<{ relname: string; relfilenode: string }>(
        `SELECT relname, relfilenode::text AS relfilenode
         FROM pg_class
         WHERE relname IN ('sys_audit_logs', 'sys_login_logs', 'sys_sessions')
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

      // No custom compatibility operator public.~~*(inet, text) or public.host(text) function is installed.
      const customOp = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM pg_operator o
         JOIN pg_namespace n ON n.oid = o.oprnamespace
         WHERE n.nspname = 'public' AND o.oprname = '~~*'`,
      );
      expect(customOp.rows[0]?.count).toBe("0");
      const customHostFn = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.proname = 'host'`,
      );
      expect(customHostFn.rows[0]?.count).toBe("0");

      // All historical IP values (IPv4, CIDR, IPv6, zone IPv6, and legacy non-inet) are preserved.
      const preservedAuditIps = await pool.query<{ ip: string | null }>(
        `SELECT ip FROM sys_audit_logs ORDER BY id`,
      );
      expect(preservedAuditIps.rows).toEqual([
        { ip: "192.168.42.6" },
        { ip: "192.0.2.61/24" },
        { ip: "2001:db8::1" },
      ]);

      const newAuditSlash32Contract = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM sys_audit_logs WHERE ${normalizedAuditExpr} ILIKE '%/32%'`,
      );
      expect(newAuditSlash32Contract.rows[0]?.count).toBe("0");

      const preservedLoginIps = await pool.query<{ ip: string | null }>(
        `SELECT ip FROM sys_login_logs ORDER BY id`,
      );
      expect(preservedLoginIps.rows).toEqual([
        { ip: "192.168.42.7" },
        { ip: "proxy:non-inet" },
        { ip: "fe80::1%eth0" },
        { ip: "fe80::1%eth0:1" },
      ]);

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

      // New writes accept valid IPv4/IPv6/RFC 4007 IPv6 zone (including colon alias) and reject invalid IPs with 22P02.
      await pool.query(
        `INSERT INTO sys_audit_logs (user_id, action, method, path, duration_ms, status_code, ip)
         VALUES
           ('u-ip-check', 'system:user:zone', 'GET', '/api/users', 9, 200, 'fe80::1%eth0'),
           ('u-ip-check', 'system:user:zone2', 'GET', '/api/users', 9, 200, 'fe80::1%eth0:1')`,
      );
      for (const badIp of [
        "not-an-ip",
        "192.0.2.1%eth0",
        "192.0.2.1%eth0:1",
        "fe80::1%",
        "fe80::1%bad zone",
      ]) {
        await expect(
          pool.query(
            `INSERT INTO sys_audit_logs (user_id, action, method, path, duration_ms, status_code, ip)
             VALUES ('u-ip-check', 'system:user:list', 'GET', '/api/users', 10, 200, $1)`,
            [badIp],
          ),
        ).rejects.toMatchObject({ code: "22P02" });
        await expect(
          pool.query(
            `INSERT INTO sys_login_logs (username, user_id, status, ip)
             VALUES ('ip_user', 'u-ip-check', 'success', $1)`,
            [badIp],
          ),
        ).rejects.toMatchObject({ code: "22P02" });
        await expect(
          pool.query(
            `INSERT INTO sys_sessions (id, token_hash, user_id, expires_at, ip_address)
             VALUES ($1, $2, 'u-ip-check', now() + interval '1 day', $3)`,
            [`sess-bad-${badIp}`, `hash-bad-${badIp}`, badIp],
          ),
        ).rejects.toMatchObject({ code: "22P02" });
      }
    } finally {
      await pool.end();
    }
  });
});
