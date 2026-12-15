import { AsyncLocalStorage } from "node:async_hooks";
import { once } from "node:events";
import { createConnection, createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";

import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import {
  checkDatabaseHealth,
  createDb,
  createDbPool,
  ltree,
  matchesKeyword,
  migrateDatabase,
  parseDbSslEnv,
  resolveDbConnectionTls,
  schema,
  seedRbacCore,
  withDatabaseRetry,
} from "@workspace/db";
import { systemSettings } from "@workspace/shared/settings";
import { and, eq, inArray, sql } from "drizzle-orm";
import { bigint, pgTable, text } from "drizzle-orm/pg-core";
import { Redis } from "ioredis";
import { Query } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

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

  it("matches a literal keyword in any search column and ignores blank filters", async () => {
    await db.insert(sampleNodes).values([
      { id: 901, name: "Part 50%_ABC", path: "9.901" },
      { id: 902, name: "Part 5000ABC", path: "9.902" },
    ]);
    const search = (keyword?: string) =>
      db
        .select({ id: sampleNodes.id })
        .from(sampleNodes)
        .where(
          and(
            inArray(sampleNodes.id, [901, 902]),
            matchesKeyword(keyword, sampleNodes.name, sql`${sampleNodes.path}::text`),
          ),
        )
        .orderBy(sampleNodes.id);

    expect(await search("  50%_abc ")).toEqual([{ id: 901 }]);
    expect(await search("9.902")).toEqual([{ id: 902 }]);
    expect(await search("  ")).toEqual([{ id: 901 }, { id: 902 }]);
    expect(await search()).toEqual([{ id: 901 }, { id: 902 }]);
  });

  it("attributes slow queries on a reused connection to their caller and reports each once", async () => {
    const request = new AsyncLocalStorage<string>();
    const reports: Array<[string | undefined, string]> = [];
    const measured = createDbPool(pgContainer.getConnectionUri(), {
      max: 1,
      slowQueryThresholdMs: 1,
      onSlowQuery: ({ sql }) => reports.push([request.getStore(), sql]),
    });

    async function queryFromCallback() {
      const client = await measured.connect();
      try {
        await client.query("SELECT pg_sleep(0.01) AS nested");
        const query = new Query("SELECT pg_sleep(0.01) AS streamed");
        const end = once(query, "end");
        client.query(query);
        await end;
      } finally {
        client.release();
      }
    }

    try {
      await request.run("first", () => measured.query("SELECT pg_sleep(0.01) AS first"));
      await request.run("second", () => {
        const { promise, resolve, reject } = Promise.withResolvers<void>();
        measured.query("SELECT pg_sleep(0.01) AS second", (error) => {
          if (error) reject(error);
          else resolve(queryFromCallback());
        });
        return promise;
      });
      expect(reports).toEqual([
        ["first", "SELECT pg_sleep(0.01) AS first"],
        ["second", "SELECT pg_sleep(0.01) AS second"],
        ["second", "SELECT pg_sleep(0.01) AS nested"],
        ["second", "SELECT pg_sleep(0.01) AS streamed"],
      ]);
    } finally {
      await measured.end();
    }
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

  it("replaces an established connection after a silent PostgreSQL socket failure", async () => {
    let discardResponses = false;
    await using proxy = createServer((client) => {
      const server = createConnection({ host: pgContainer.getHost(), port: pgContainer.getPort() });
      client.pipe(server);
      server.on("data", (data) => {
        if (!discardResponses) client.write(data);
      });
      client.on("close", () => server.destroy());
      client.on("error", () => server.destroy());
      server.on("close", () => client.destroy());
      server.on("error", () => client.destroy());
    });
    await once(proxy.listen(0, "127.0.0.1"), "listening");
    const address = proxy.address();
    if (!address || typeof address === "string") throw new Error("Expected a TCP listener");

    const uri = new URL(pgContainer.getConnectionUri());
    uri.hostname = "127.0.0.1";
    uri.port = String(address.port);
    const probePool = createDbPool(uri.href, { max: 1 });
    try {
      expect((await checkDatabaseHealth(probePool)).ok).toBe(true);
      discardResponses = true;
      expect((await checkDatabaseHealth(probePool, 150)).ok).toBe(false);
      discardResponses = false;
      expect((await checkDatabaseHealth(probePool)).ok).toBe(true);
    } finally {
      await probePool.end();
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
        publicationNumber: 1,
        createdBy: "notice_test_user",
      })
      .returning();
    expect(notice).toBeDefined();

    const receipt = { noticeId: notice!.id, publicationNumber: 1, userId: "notice_test_user" };
    await db.insert(schema.sysNoticeReads).values(receipt);
    await expect(db.insert(schema.sysNoticeReads).values(receipt)).rejects.toMatchObject({
      cause: { code: "23505" },
    });
    await db.insert(schema.sysNoticeReads).values({ ...receipt, publicationNumber: 2 });
    const receipts = await db
      .select()
      .from(schema.sysNoticeReads)
      .where(eq(schema.sysNoticeReads.noticeId, notice!.id))
      .orderBy(schema.sysNoticeReads.publicationNumber);
    expect(receipts.map((row) => row.publicationNumber)).toEqual([1, 2]);
  });

  it("recovers from real PostgreSQL idle client termination, truncates oversized slow SQL, and retries transient deadlocks", async () => {
    const poolErrorCodes: Array<string | undefined> = [];
    const slowSqls: string[] = [];
    const guardedPool = createDbPool(pgContainer.getConnectionUri(), {
      max: 1,
      slowQueryThresholdMs: 1,
      maxSlowQuerySqlLength: 32,
      onPoolError: (error) => poolErrorCodes.push((error as { code?: string }).code),
      onSlowQuery: ({ sql: querySql }) => slowSqls.push(querySql),
    });
    const terminatorPool = createDbPool(pgContainer.getConnectionUri(), { max: 1 });

    try {
      const pidResult = await guardedPool.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
      const idlePid = pidResult.rows[0]!.pid;

      // Terminate the real idle PostgreSQL backend; pool.on("error") must receive 57P01 without crashing.
      await terminatorPool.query("SELECT pg_terminate_backend($1)", [idlePid]);
      for (let i = 0; i < 40 && poolErrorCodes.length === 0; i += 1) {
        await delay(25);
      }
      expect(poolErrorCodes).toContain("57P01");

      // Subsequent query opens a fresh connection and succeeds cleanly.
      const recoveredQuery = await guardedPool.query<{ pid: number; ok: number }>(
        "SELECT pg_backend_pid() AS pid, 1 AS ok",
      );
      expect(recoveredQuery.rows[0]?.ok).toBe(1);
      expect(recoveredQuery.rows[0]?.pid).not.toBe(idlePid);

      await guardedPool.query(`SELECT pg_sleep(0.01) AS "${"x".repeat(80)}"`);
      expect(slowSqls.some((entry) => entry.includes("... [truncated "))).toBe(true);
    } finally {
      await terminatorPool.end();
      await guardedPool.end();
    }

    let attempts = 0;
    const recovered = await withDatabaseRetry(
      async () => {
        attempts += 1;
        if (attempts < 2) {
          throw Object.assign(new Error("deadlock detected"), { code: "40P01" });
        }
        return "ok";
      },
      { baseDelayMs: 5 },
    );
    expect(recovered).toBe("ok");
    expect(attempts).toBe(2);

    let nonRetryAttempts = 0;
    await expect(
      withDatabaseRetry(async () => {
        nonRetryAttempts += 1;
        throw Object.assign(new Error("unique violation"), { code: "23505" });
      }),
    ).rejects.toThrow("unique violation");
    expect(nonRetryAttempts).toBe(1);
  });

  it("enforces SQL CHECK constraints, strictly advancing updated_at triggers, valid concurrent indexes, and User soft-delete uniqueness", async () => {
    await migrateDatabase(db);

    await expect(
      db.execute(
        sql`INSERT INTO sys_departments (name, path, status) VALUES ('Bad', '9999', 'invalid')`,
      ),
    ).rejects.toMatchObject({ cause: { code: "23514" } });

    await expect(
      db.execute(
        sql`INSERT INTO sys_translations (entity_type, entity_id, locale, translations) VALUES ('dict_type', '1', 'zh-CN', '{"name":"x"}'::jsonb)`,
      ),
    ).rejects.toMatchObject({ cause: { code: "23514" } });

    // Verify database-level updated_at trigger strictly advances timestamp even when UPDATE omits updated_at
    const pastTimestamp = new Date(Date.now() - 60_000);
    const [configRow] = await db
      .insert(schema.sysConfigs)
      .values({
        configKey: "trigger.test",
        name: "Trigger Test",
        configValue: "v1",
        updatedAt: pastTimestamp,
      })
      .returning({ id: schema.sysConfigs.id, updatedAt: schema.sysConfigs.updatedAt });
    await db.execute(sql`UPDATE sys_configs SET config_value = 'v2' WHERE id = ${configRow!.id}`);
    const [afterUpdate] = await db
      .select({ updatedAt: schema.sysConfigs.updatedAt })
      .from(schema.sysConfigs)
      .where(eq(schema.sysConfigs.id, configRow!.id));
    expect(afterUpdate!.updatedAt.getTime()).toBeGreaterThan(configRow!.updatedAt.getTime());

    // Verify active case-insensitive partial unique indexes allow reusing archived usernames/emails
    await db.insert(schema.sysUsers).values({
      id: "soft-user-1",
      name: "Soft User One",
      email: "Reuse@Example.com",
      username: "ReuseName",
      passwordHash: "unused-test-password-hash",
    });
    await expect(
      db.insert(schema.sysUsers).values({
        id: "soft-user-dup",
        name: "Dup User",
        email: "other@example.com",
        username: "reusename",
        passwordHash: "unused-test-password-hash",
      }),
    ).rejects.toMatchObject({ cause: { code: "23505" } });

    await db
      .update(schema.sysUsers)
      .set({ deletedAt: new Date() })
      .where(eq(schema.sysUsers.id, "soft-user-1"));

    await db.insert(schema.sysUsers).values({
      id: "soft-user-2",
      name: "Soft User Two",
      email: "reuse@example.com",
      username: "reusename",
      passwordHash: "unused-test-password-hash",
    });

    // Verify key concurrent FK and composite indexes exist AND are valid/ready in pg_index
    const expectedIndexes = [
      "sys_attachments_linked_by_idx",
      "sys_audit_logs_user_id_created_at_idx",
      "sys_departments_path_uidx",
      "sys_export_jobs_biz_type_idx",
      "sys_export_jobs_file_id_idx",
      "sys_login_logs_username_created_at_idx",
      "sys_sessions_user_id_expires_at_idx",
      "sys_users_active_email_uidx",
      "sys_users_active_username_uidx",
    ];
    const indexes = await pool.query<{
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
      [expectedIndexes],
    );
    expect(indexes.rows).toEqual(
      expectedIndexes.map((relname) => ({ relname, indisvalid: true, indisready: true })),
    );

    // Export Job biz_type is enforced at the database level via sys_export_biz_types FK
    // while still permitting ADR-0013 business modules to register extension types.
    await expect(
      pool.query(
        `INSERT INTO sys_export_jobs (biz_type, file_name, created_by)
         VALUES ('unregistered', 'review.xlsx', 'soft-user-2')`,
      ),
    ).rejects.toMatchObject({
      code: "23503",
      constraint: "sys_export_jobs_biz_type_sys_export_biz_types_code_fk",
    });

    await pool.query(
      `INSERT INTO sys_export_jobs (biz_type, file_name, created_by)
       VALUES ('users', 'users.xlsx', 'soft-user-2')`,
    );

    await pool.query(`INSERT INTO sys_export_biz_types (code) VALUES ('projects')`);
    await pool.query(
      `INSERT INTO sys_export_jobs (biz_type, file_name, created_by)
       VALUES ('projects', 'projects.xlsx', 'soft-user-2')`,
    );
  });

  it("enforces transaction-local timeouts without backend leakage and resolves TLS mTLS/conflicts", async () => {
    // 1. Autocommit and explicit transactions enforce target timeouts via SET LOCAL without polluting session GUCs
    const shortTimeoutPool = createDbPool(pgContainer.getConnectionUri(), {
      max: 1,
      statement_timeout: 80,
      lock_timeout: 120,
      idle_in_transaction_session_timeout: 5_000,
    });
    try {
      const autoSettings = await shortTimeoutPool.query<{ st: string; lt: string }>(
        "SELECT current_setting('statement_timeout') AS st, current_setting('lock_timeout') AS lt",
      );
      expect(autoSettings.rows).toEqual([{ st: "80ms", lt: "120ms" }]);

      await expect(shortTimeoutPool.query("SELECT pg_sleep(0.35)")).rejects.toMatchObject({
        code: "57014",
      });

      const txClient = await shortTimeoutPool.connect();
      try {
        await txClient.query("BEGIN");
        // SET LOCAL after BEGIN must not take a snapshot, so SET TRANSACTION ISOLATION LEVEL succeeds.
        await txClient.query("SET TRANSACTION ISOLATION LEVEL SERIALIZABLE");
        const shown = await txClient.query<{ st: string; lt: string }>(
          "SELECT current_setting('statement_timeout') AS st, current_setting('lock_timeout') AS lt",
        );
        expect(shown.rows).toEqual([{ st: "80ms", lt: "120ms" }]);
        await txClient.query("COMMIT");

        // Comment-prefixed BEGIN, START /* trace */ TRANSACTION, SAVEPOINT rollbacks, and COMMIT AND CHAIN
        // must preserve exact PostgreSQL transaction boundaries (matching native pg.Pool).
        await txClient.query("CREATE TEMP TABLE IF NOT EXISTS review_rollback (id int)");
        await txClient.query("TRUNCATE review_rollback");

        for (const beginSql of [
          "/* trace */ BEGIN",
          "-- trace\nBEGIN",
          "BEGIN",
          "START /* trace */ TRANSACTION",
        ]) {
          await txClient.query(beginSql);
          await txClient.query("INSERT INTO review_rollback VALUES (1)");
          await txClient.query("ROLLBACK");
          const countAfter = await txClient.query<{ cnt: string }>(
            "SELECT count(*)::text AS cnt FROM review_rollback",
          );
          expect(countAfter.rows[0]?.cnt).toBe("0");
        }

        // ROLLBACK WORK TO SAVEPOINT and comment-containing ROLLBACK TO SAVEPOINT stay inside the transaction.
        for (const rollbackToSavepointSql of [
          "ROLLBACK WORK TO SAVEPOINT sp_keep",
          "ROLLBACK /* trace */ TO SAVEPOINT sp_keep",
        ]) {
          await txClient.query("BEGIN");
          await txClient.query("SAVEPOINT sp_keep");
          await txClient.query("INSERT INTO review_rollback VALUES (1)");
          await txClient.query(rollbackToSavepointSql);
          await txClient.query("INSERT INTO review_rollback VALUES (2)");
          await txClient.query("ROLLBACK");
          const countAfter = await txClient.query<{ cnt: string }>(
            "SELECT count(*)::text AS cnt FROM review_rollback",
          );
          expect(countAfter.rows[0]?.cnt).toBe("0");
        }

        // Mid-batch BEGIN (`SELECT 1; BEGIN; INSERT ...`) must preserve the explicit transaction
        // so a subsequent ROLLBACK undoes the insert (matching native pg.Pool).
        await txClient.query("SELECT 1; BEGIN; INSERT INTO review_rollback VALUES (99)");
        await txClient.query("ROLLBACK");
        const afterMidBatchBegin = await txClient.query<{ cnt: string }>(
          "SELECT count(*)::text AS cnt FROM review_rollback",
        );
        expect(afterMidBatchBegin.rows[0]?.cnt).toBe("0");

        // COMMIT AND CHAIN followed by statements in the SAME batch must enforce statement_timeout
        // inside the chained transaction AND on subsequent statements.
        await txClient.query("BEGIN");
        await txClient.query("INSERT INTO review_rollback VALUES (10)");
        await txClient.query("COMMIT AND CHAIN");
        const chainedSetting = await txClient.query<{ st: string }>(
          "SELECT current_setting('statement_timeout') AS st",
        );
        expect(chainedSetting.rows).toEqual([{ st: "80ms" }]);
        await txClient.query("INSERT INTO review_rollback VALUES (20)");
        await txClient.query("ROLLBACK");
        const afterChain = await txClient.query<{ id: number }>(
          "SELECT id FROM review_rollback ORDER BY id",
        );
        expect(afterChain.rows).toEqual([{ id: 10 }]);
        await txClient.query("TRUNCATE review_rollback");

        await txClient.query("BEGIN");
        await expect(
          txClient.query(
            "COMMIT AND CHAIN; SELECT current_setting('statement_timeout') AS st, pg_sleep(0.23)",
          ),
        ).rejects.toMatchObject({ code: "57014" });
        await txClient.query("ROLLBACK");

        await txClient.query("BEGIN");
        const chainedBatchOk = (await txClient.query(
          "COMMIT AND CHAIN; SELECT current_setting('statement_timeout') AS st",
        )) as unknown as Array<{ command: string; rows: Array<{ st?: string }> }>;
        expect(chainedBatchOk.map((entry) => entry.command)).toEqual(["COMMIT", "SELECT"]);
        expect(chainedBatchOk[1]?.rows).toEqual([{ st: "80ms" }]);
        const nextInChainedTx = await txClient.query<{ st: string }>(
          "SELECT current_setting('statement_timeout') AS st",
        );
        expect(nextInChainedTx.rows).toEqual([{ st: "80ms" }]);
        await txClient.query("ROLLBACK");

        // Non-transactional REINDEX INDEX CONCURRENTLY and REINDEX SCHEMA must execute outside a transaction block (no 25001).
        await txClient.query("CREATE TABLE IF NOT EXISTS review_reindex_tbl (id int PRIMARY KEY)");
        await txClient.query("REINDEX INDEX CONCURRENTLY review_reindex_tbl_pkey");
        await txClient.query("DROP TABLE review_reindex_tbl");

        // Savepoint recovery must stay intact when a batch inside an existing transaction errors (no outer ROLLBACK).
        await txClient.query("CREATE TEMP TABLE IF NOT EXISTS review_sp_tbl (id int PRIMARY KEY)");
        await txClient.query("TRUNCATE review_sp_tbl");
        await txClient.query("BEGIN");
        await txClient.query("INSERT INTO review_sp_tbl VALUES (1)");
        await txClient.query("SAVEPOINT s_keep");
        await expect(
          txClient.query("INSERT INTO review_sp_tbl VALUES (1); COMMIT;"),
        ).rejects.toMatchObject({ code: "23505" });
        await txClient.query("ROLLBACK TO SAVEPOINT s_keep");
        await txClient.query("COMMIT");
        const spRows = await txClient.query<{ id: number }>("SELECT id FROM review_sp_tbl");
        expect(spRows.rows).toEqual([{ id: 1 }]);

        // Unicode dollar-quote tags ($标签$) and identifiers containing $ (a$b$) must preserve literals and BEGIN boundaries.
        const dollarRes = (await txClient.query(
          "SELECT $标签$one; BEGIN; two$标签$ AS label; SELECT 2 AS n",
        )) as unknown as Array<{ rows: Array<{ label?: string; n?: number }> }>;
        expect(dollarRes[0]?.rows).toEqual([{ label: "one; BEGIN; two" }]);
        expect(dollarRes[1]?.rows).toEqual([{ n: 2 }]);

        await txClient.query("TRUNCATE review_rollback");
        await txClient.query("SELECT 1 AS a$b$; BEGIN; INSERT INTO review_rollback VALUES (77)");
        await txClient.query("ROLLBACK");
        const afterDollarIdent = await txClient.query<{ cnt: string }>(
          "SELECT count(*)::text AS cnt FROM review_rollback",
        );
        expect(afterDollarIdent.rows[0]?.cnt).toBe("0");

        // Autocommit statements BEFORE BEGIN or AFTER COMMIT/ROLLBACK in a batch must still enforce 80ms timeout.
        await expect(
          txClient.query(
            "SELECT current_setting('statement_timeout') AS st, pg_sleep(0.22); BEGIN; COMMIT;",
          ),
        ).rejects.toMatchObject({ code: "57014" });
        await expect(
          txClient.query(
            "BEGIN; SELECT 1; COMMIT; SELECT current_setting('statement_timeout') AS st, pg_sleep(0.22)",
          ),
        ).rejects.toMatchObject({ code: "57014" });

        // String literals mentioning 'create index concurrently' must NOT bypass statement_timeout.
        await expect(
          txClient.query("SELECT 'create index concurrently' AS note, pg_sleep(0.27)"),
        ).rejects.toMatchObject({ code: "57014" });

        // pg.Query submittable and single-call explicit transaction batches must enforce the same pool timeout.
        const slowSubmittable = txClient.query(
          new Query("SELECT current_setting('statement_timeout') AS st, pg_sleep(0.27)"),
        );
        const submittableErr = await new Promise<Error | null>((resolvePromise) => {
          slowSubmittable.once("end", () => resolvePromise(null));
          slowSubmittable.once("error", (err) => resolvePromise(err));
        });
        expect(submittableErr).toMatchObject({ code: "57014" });

        // Client remains clean and reusable after a timed-out submittable and batch.
        const fastSubmittable = txClient.query(
          new Query("SELECT current_setting('statement_timeout') AS st"),
        );
        const submittableRows: Array<{ st: string }> = [];
        fastSubmittable.on("row", (row: { st: string }) => submittableRows.push(row));
        await once(fastSubmittable, "end");
        expect(submittableRows).toEqual([{ st: "80ms" }]);

        await expect(txClient.query("BEGIN; SELECT pg_sleep(0.27); COMMIT;")).rejects.toMatchObject(
          { code: "57014" },
        );

        const batchOk = await txClient.query(
          "BEGIN; SELECT current_setting('statement_timeout') AS st; COMMIT;",
        );
        expect(Array.isArray(batchOk)).toBe(true);
        const batchResults = batchOk as unknown as Array<{
          command: string;
          rows: Array<{ st?: string }>;
        }>;
        expect(batchResults.map((r) => r.command)).toEqual(["BEGIN", "SELECT", "COMMIT"]);
        expect(batchResults[1]?.rows).toEqual([{ st: "80ms" }]);

        // Multi-statement prefix writes before BEGIN / ROLLBACK / ROLLBACK AND CHAIN must preserve
        // PostgreSQL's implicit transaction rollback boundary (never committing before BEGIN/ROLLBACK).
        await txClient.query("CREATE TEMP TABLE IF NOT EXISTS tx_boundary_events (id integer)");
        await txClient.query("TRUNCATE tx_boundary_events");
        const prefixBeginResults = (await txClient.query(
          "INSERT INTO tx_boundary_events VALUES (1); BEGIN; INSERT INTO tx_boundary_events VALUES (2)",
        )) as unknown as Array<{ command: string }>;
        expect(prefixBeginResults.map((r) => r.command)).toEqual(["INSERT", "BEGIN", "INSERT"]);
        await txClient.query("ROLLBACK");
        expect(
          (await txClient.query<{ id: number }>("SELECT id FROM tx_boundary_events ORDER BY id"))
            .rows,
        ).toEqual([]);

        await txClient.query(
          "INSERT INTO tx_boundary_events VALUES (1); BEGIN; INSERT INTO tx_boundary_events VALUES (2)",
        );
        await txClient.query("COMMIT");
        expect(
          (await txClient.query<{ id: number }>("SELECT id FROM tx_boundary_events ORDER BY id"))
            .rows,
        ).toEqual([{ id: 1 }, { id: 2 }]);

        await txClient.query("TRUNCATE tx_boundary_events");
        await txClient.query("INSERT INTO tx_boundary_events VALUES (1); ROLLBACK");
        expect(
          (await txClient.query<{ id: number }>("SELECT id FROM tx_boundary_events ORDER BY id"))
            .rows,
        ).toEqual([]);

        await txClient.query(
          "INSERT INTO tx_boundary_events VALUES (1); ROLLBACK AND CHAIN; INSERT INTO tx_boundary_events VALUES (2)",
        );
        await txClient.query("COMMIT");
        expect(
          (await txClient.query<{ id: number }>("SELECT id FROM tx_boundary_events ORDER BY id"))
            .rows,
        ).toEqual([{ id: 2 }]);

        await txClient.query("TRUNCATE tx_boundary_events");
        await txClient.query(
          "BEGIN; INSERT INTO tx_boundary_events VALUES (1); COMMIT; INSERT INTO tx_boundary_events VALUES (2)",
        );
        expect(
          (await txClient.query<{ id: number }>("SELECT id FROM tx_boundary_events ORDER BY id"))
            .rows,
        ).toEqual([{ id: 1 }, { id: 2 }]);
      } finally {
        txClient.release();
      }

      // pool.query(new Query(...)) must resolve its Promise and release the connection back to a max=1 pool.
      const pooledSubmittablePromise = shortTimeoutPool.query(
        new Query("SELECT 1 AS value"),
      ) as unknown as Promise<{ rows: Array<{ value: number }> }>;
      expect(pooledSubmittablePromise).toBeInstanceOf(Promise);
      const pooledSubmittable = await pooledSubmittablePromise;
      expect(pooledSubmittable.rows).toEqual([{ value: 1 }]);
      expect(shortTimeoutPool.idleCount).toBe(1);
      const nextAfterSubmittable = await shortTimeoutPool.query<{ value: number }>(
        "SELECT 2 AS value",
      );
      expect(nextAfterSubmittable.rows).toEqual([{ value: 2 }]);

      const timedOutSubmittablePromise = shortTimeoutPool.query(
        new Query("SELECT pg_sleep(0.27)"),
      ) as unknown as Promise<unknown>;
      expect(timedOutSubmittablePromise).toBeInstanceOf(Promise);
      await expect(timedOutSubmittablePromise).rejects.toMatchObject({ code: "57014" });
      expect(shortTimeoutPool.totalCount - shortTimeoutPool.idleCount).toBe(0);
      const afterTimeoutSubmittable = await shortTimeoutPool.query<{ value: number }>(
        "SELECT 3 AS value",
      );
      expect(afterTimeoutSubmittable.rows).toEqual([{ value: 3 }]);
      expect(shortTimeoutPool.idleCount).toBe(1);
    } finally {
      await shortTimeoutPool.end();
    }

    // URL timeout query params are extracted and stripped before connecting (never sent as StartupMessage params).
    const urlWithTimeout = new URL(pgContainer.getConnectionUri());
    urlWithTimeout.searchParams.set("statement_timeout", "80");
    urlWithTimeout.searchParams.set("lock_timeout", "120");
    const urlTimeoutPool = createDbPool(urlWithTimeout.href, { max: 1 });
    try {
      const urlShown = await urlTimeoutPool.query<{ st: string; lt: string }>(
        "SELECT current_setting('statement_timeout') AS st, current_setting('lock_timeout') AS lt",
      );
      expect(urlShown.rows).toEqual([{ st: "80ms", lt: "120ms" }]);
      await expect(urlTimeoutPool.query("SELECT pg_sleep(0.27)")).rejects.toMatchObject({
        code: "57014",
      });
    } finally {
      await urlTimeoutPool.end();
    }

    // 2. Unified TLS precedence preserves URL client cert/key/passphrase, strips URL SSL params so DB_SSL_CA
    // is never overwritten, and rejects contradictory verification modes before connecting.
    const pem = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----";
    const clientCertPem = "-----BEGIN CERTIFICATE-----\nCLIENTCERT\n-----END CERTIFICATE-----";
    const clientKeyPem = "-----BEGIN PRIVATE KEY-----\nCLIENTKEY\n-----END PRIVATE KEY-----";
    const resolvedWithUrlSsl = resolveDbConnectionTls(
      `postgresql://admin:pass@db.example.test:5432/app?sslmode=require&sslcert=${encodeURIComponent(clientCertPem)}&sslkey=${encodeURIComponent(clientKeyPem)}&sslpassword=secret&application_name=api`,
      { mode: "verify-full", ca: pem },
    );
    expect(resolvedWithUrlSsl.connectionString).toBe(
      "postgresql://admin:pass@db.example.test:5432/app?application_name=api",
    );
    expect(resolvedWithUrlSsl.ssl).toEqual({
      rejectUnauthorized: true,
      ca: pem,
      cert: clientCertPem,
      key: clientKeyPem,
      passphrase: "secret",
    });

    expect(() =>
      resolveDbConnectionTls("postgresql://admin:pass@db.example.test:5432/app?sslmode=require", {
        mode: "disable",
      }),
    ).toThrow(/Conflicting database TLS configuration/i);

    expect(() =>
      resolveDbConnectionTls("postgresql://admin:pass@db.example.test:5432/app?sslmode=disable", {
        mode: "verify-full",
        ca: pem,
      }),
    ).toThrow(/Conflicting database TLS configuration/i);

    expect(() =>
      resolveDbConnectionTls(
        "postgresql://admin:pass@db.example.test:5432/app?sslmode=verify-full",
        {
          mode: "require",
        },
      ),
    ).toThrow(/Conflicting database TLS configuration/i);

    expect(() =>
      resolveDbConnectionTls("postgresql://admin:pass@db.example.test:5432/app?sslmode=no-verify", {
        mode: "verify-full",
        ca: pem,
      }),
    ).toThrow(/Conflicting database TLS configuration/i);

    expect(() =>
      resolveDbConnectionTls("postgresql://admin:pass@db.example.test:5432/app", {
        mode: "verify-full",
        rejectUnauthorized: false,
      }),
    ).toThrow(/Conflicting database TLS configuration/i);

    // 3. Shared TLS env parsing accepts Zod stringbool vocabulary (yes/no/on/off/1/0/true/false)
    // and rejects invalid values across API, Worker, and standalone migration CLI.
    expect(parseDbSslEnv({ DB_SSL_MODE: "require", DB_SSL_REJECT_UNAUTHORIZED: "yes" })).toEqual({
      mode: "require",
      ca: undefined,
      rejectUnauthorized: true,
    });
    expect(parseDbSslEnv({ DB_SSL_MODE: "require", DB_SSL_REJECT_UNAUTHORIZED: "off" })).toEqual({
      mode: "require",
      ca: undefined,
      rejectUnauthorized: false,
    });
    expect(() =>
      parseDbSslEnv({ DB_SSL_MODE: "require", DB_SSL_REJECT_UNAUTHORIZED: "maybe" }),
    ).toThrow(/Invalid DB_SSL_REJECT_UNAUTHORIZED/i);
  });
});
