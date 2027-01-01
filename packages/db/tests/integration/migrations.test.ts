import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import {
  createDb,
  createDbPool,
  MIGRATION_ADVISORY_LOCK_KEY,
  migrateDatabase,
  resolveMigrationsFolder,
  runDatabaseMigrations,
  schema,
} from "@tenson/db";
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

  it("retries failed concurrent index builds and rejects conflicting definitions", async () => {
    await runDatabaseMigrations(databaseUrl);
    const pool = createDbPool(databaseUrl, { max: 1 });
    const db = createDb(pool);
    const folder = await mkdtemp(resolve(tmpdir(), "tenson-migration-"));
    try {
      // Exercise an incremental migration independently of the release's current schema.
      await mkdir(resolve(folder, "meta"));
      await writeFile(
        resolve(folder, "meta/_journal.json"),
        JSON.stringify({
          version: "7",
          dialect: "postgresql",
          entries: [
            { idx: 0, version: "7", tag: "index_test", when: Date.now(), breakpoints: true },
          ],
        }),
      );
      await writeFile(
        resolve(folder, "index_test.sql"),
        "CREATE UNIQUE INDEX CONCURRENTLY migration_probe_idx ON migration_probe (code);",
      );
      const apply = () => migrateDatabase(db, { migrationsFolder: folder });
      await pool.query(
        "CREATE TABLE migration_probe (code text); INSERT INTO migration_probe VALUES ('first'), ('first')",
      );
      await pool.query("CREATE INDEX migration_probe_idx ON migration_probe USING hash (code)");
      await expect(apply()).rejects.toThrow("conflicts with required migration definition");
      await pool.query("DROP INDEX migration_probe_idx");
      await expect(apply()).rejects.toThrow();
      const valid = async () =>
        (
          await pool.query(
            "SELECT indisvalid FROM pg_index WHERE indexrelid = 'migration_probe_idx'::regclass",
          )
        ).rows[0].indisvalid;
      expect(await valid()).toBe(false);
      await pool.query("TRUNCATE migration_probe");
      await apply();
      expect(await valid()).toBe(true);
      await apply();
      await expect(
        pool.query("INSERT INTO migration_probe VALUES ('same'), ('same')"),
      ).rejects.toMatchObject({ code: "23505" });
    } finally {
      await pool.end();
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("defaults Agent Definition delegation to empty and enforces both limits", async () => {
    await runDatabaseMigrations(databaseUrl);
    const pool = createDbPool(databaseUrl, { max: 1 });
    try {
      const { rows } = await pool.query(
        "WITH d AS (INSERT INTO agent_definitions (slug, name) VALUES ('report', 'Report') RETURNING id) INSERT INTO agent_definition_versions (definition_id,version_number,tools,binding_snapshots) SELECT id,1,'{}','{}' FROM d RETURNING delegate_agent_slugs, max_delegation_depth, max_delegations_per_run",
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
            "UPDATE agent_definition_versions SET max_delegation_depth=$1, max_delegations_per_run=$2 WHERE definition_id=(SELECT id FROM agent_definitions WHERE slug='report')",
            [depth, count],
          ),
        ).rejects.toMatchObject({ code: "23514" });
      }
    } finally {
      await pool.end();
    }
  });

  it("upgrades 0006 targeted publications to per-User Notifications without changing Notices or their receipts", async () => {
    const admin = createDbPool(databaseUrl, { max: 1 });
    try {
      await admin.query("CREATE DATABASE notification_upgrade");
    } finally {
      await admin.end();
    }
    const pool = createDbPool(new URL("/notification_upgrade", databaseUrl).href, { max: 1 });
    const migrations = resolveMigrationsFolder();
    const apply = async (file: string) =>
      pool.query(await readFile(resolve(migrations, file), "utf8"));
    try {
      for (const file of [
        "0000_initial.sql",
        "0001_knowledge_sections.sql",
        "0002_colorful_champions.sql",
        "0003_careless_rictor.sql",
        "0004_optimal_amazoness.sql",
        "0005_damp_black_widow.sql",
        "0006_known_richard_fisk.sql",
      ])
        await apply(file);

      await pool.query(`
        INSERT INTO sys_users (id, username, name, email) VALUES
          ('alice', 'alice', 'Alice', 'alice@example.test'),
          ('bob', 'bob', 'Bob', 'bob@example.test');
        INSERT INTO sys_notices
          (title, status, publication_number, recipient_user_ids, action_url, content, published_at)
        VALUES
          ('News', 'published', 2, NULL, NULL,
           '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Everyone"}]}]}',
           '2026-05-01T00:00:00Z'),
          ('Health', 'published', 1, '{alice,bob,removed-user}', '/system/webhooks',
           '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"Unhealthy"}]}]}',
           '2026-05-02T00:00:00Z'),
          ('Briefing', 'published', 1, '{alice}', '/agent/automations?automationId=3&runId=7',
           '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"第一段"}]},
             {"type":"paragraph"},{"type":"paragraph","content":[{"type":"text","text":"末段"}]}]}',
           '2026-05-03T00:00:00Z'),
          ('History', 'published', 1, '{bob}', NULL,
           '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"No link"}]}]}',
           '2026-05-04T00:00:00Z');
        INSERT INTO sys_notice_reads (notice_id, publication_number, user_id, read_at)
          SELECT id, publication_number, 'alice', '2026-05-05T01:02:03.456Z'
          FROM sys_notices WHERE title IN ('News', 'Health');
      `);
      await apply("0007_notification_hub.sql");

      const db = createDb(pool);
      const {
        sysNotifications: notifications,
        sysNotices: notices,
        sysNoticeReads: reads,
      } = schema;
      const health = {
        topicKey: "ops.webhook_health",
        severity: "warning",
        title: "Health",
        body: "Unhealthy",
        actionUrl: "/system/webhooks",
        createdAt: new Date("2026-05-02T00:00:00Z"),
      };
      const readAt = new Date("2026-05-05T01:02:03.456Z");
      expect(
        await db
          .select()
          .from(notifications)
          .orderBy(notifications.createdAt, notifications.userId),
      ).toMatchObject([
        { ...health, userId: "alice", readAt },
        { ...health, userId: "bob", readAt: null },
        {
          title: "Briefing",
          userId: "alice",
          topicKey: "agent.automation",
          body: "第一段\n\n末段",
          actionUrl: "/agent/automations?automationId=3&runId=7",
          createdAt: new Date("2026-05-03T00:00:00Z"),
          readAt: null,
        },
        {
          title: "History",
          userId: "bob",
          topicKey: "legacy.notice",
          body: "No link",
          actionUrl: null,
          createdAt: new Date("2026-05-04T00:00:00Z"),
          readAt: null,
        },
      ]);
      expect(await db.select().from(notices)).toMatchObject([
        {
          title: "News",
          publicationNumber: 2,
          status: "published",
          content: { content: [{ content: [{ text: "Everyone" }] }] },
        },
      ]);
      expect(await db.select().from(reads)).toMatchObject([
        { publicationNumber: 2, userId: "alice", readAt },
      ]);
      expect(
        (
          await pool.query(`
        SELECT column_name FROM information_schema.columns
        WHERE table_name = 'sys_notices' AND column_name IN ('recipient_user_ids', 'action_url')
      `)
        ).rows,
      ).toEqual([]);
    } finally {
      await pool.end();
    }
  });

  it("upgrades 0003 bindings and preserves run attribution after thread deletion", async () => {
    const admin = createDbPool(databaseUrl, { max: 1 });
    try {
      await admin.query("CREATE DATABASE version_upgrade");
    } finally {
      await admin.end();
    }
    const pool = createDbPool(new URL("/version_upgrade", databaseUrl).href, { max: 1 });
    const migrations = resolveMigrationsFolder();
    const apply = async (file: string) =>
      pool.query(await readFile(resolve(migrations, file), "utf8"));
    try {
      for (const file of [
        "0000_initial.sql",
        "0001_knowledge_sections.sql",
        "0002_colorful_champions.sql",
        "0003_careless_rictor.sql",
      ])
        await apply(file);
      await pool.query(`
     INSERT INTO sys_users (id, username, name, email) VALUES ('owner','owner','Owner','owner@example.test');
     INSERT INTO sys_departments (name,path) VALUES ('Knowledge','1');
     INSERT INTO agent_model_connections (id,name,provider,base_url,account_id,gateway_id)
       VALUES ('gateway','Gateway','custom','https://example.test/v1','','');
     INSERT INTO agent_models (id,connection_id,name,display_name,type,enabled)
       VALUES ('main','gateway','chat-main','Assistant','llm',true),
              ('backup','gateway','chat-secondary','','llm',true);
     INSERT INTO agent_definitions (slug,name,tools,system_prompt,model_id,api,fallback_model_ids)
       VALUES ('test','Test','{}','Instructions','main','responses','{backup}');
     INSERT INTO agent_knowledge_bases (name,description,dept_id,created_by,updated_by)
       SELECT 'Manual','',id,'owner','owner' FROM sys_departments WHERE name='Knowledge';
     INSERT INTO agent_definition_knowledge_bases (definition_id,knowledge_base_id)
       SELECT d.id,b.id FROM agent_definitions d CROSS JOIN agent_knowledge_bases b WHERE d.slug='test';
     INSERT INTO agent_skills (slug,name,description,content_md,source_kind,bundle_sha256,has_scripts,file_count,required_permissions,agent_ids)
       VALUES ('guide','Guide','','Steps','inline','abc',false,1,'{}','{copilot,test}');
     INSERT INTO agent_mcp_servers (slug,name,transport,url,agent_ids) VALUES ('tools','Tools','http','https://example.test','{test}');
     INSERT INTO agent_threads (id,agent_id,user_id,title) VALUES ('thread','test','owner','Title');
     INSERT INTO agent_runs (run_id,thread_id,status,started_at) VALUES ('run','thread','completed',1);
     INSERT INTO agent_interrupts (interrupt_id,thread_id,run_id,status,requested_at,payload) VALUES ('interrupt','thread','run','resolved',1,'{}');
    `);
      await apply("0004_optimal_amazoness.sql");
      const db = createDb(pool);
      const { agentDefinitions: d, agentDefinitionVersions: v } = schema;
      const rows = await db
        .select({ slug: d.slug, version: v })
        .from(d)
        .innerJoin(v, eq(d.publishedVersionId, v.id))
        .orderBy(d.slug);
      expect(rows).toMatchObject([
        {
          slug: "copilot",
          version: { versionNumber: 1, skillIds: [1], mcpServerIds: [], knowledgeBaseIds: [] },
        },
        {
          slug: "test",
          version: {
            versionNumber: 1,
            systemPrompt: "Instructions",
            modelId: "main",
            modelName: "chat-main",
            fallbackModelIds: ["backup"],
            skillIds: [1],
            mcpServerIds: [1],
            knowledgeBaseIds: [1],
            bindingSnapshots: {
              models: { main: "Assistant", backup: "chat-secondary" },
              skills: { "1": "Guide" },
              mcpServers: { "1": "Tools" },
              knowledgeBases: { "1": "Manual" },
            },
          },
        },
      ]);
      await pool.query("DELETE FROM agent_threads");
      expect(await db.select().from(schema.agentRuns)).toMatchObject([
        {
          threadId: null,
          agentSlug: "test",
          originThreadId: "thread",
          userId: "owner",
          definitionVersionId: null,
        },
      ]);
      expect(await db.select().from(schema.agentInterrupts)).toMatchObject([
        { threadId: null, runId: "run" },
      ]);
    } finally {
      await pool.end();
    }
  });

  it("upgrades 0000 Knowledge Bases to global Model Assignments and flags mismatched embeddings", async () => {
    // The other tests share a fully migrated database, so start this upgrade in an empty one.
    const admin = createDbPool(databaseUrl, { max: 1 });
    try {
      await admin.query("CREATE DATABASE knowledge_upgrade");
    } finally {
      await admin.end();
    }

    const pool = createDbPool(new URL("/knowledge_upgrade", databaseUrl).href, { max: 1 });
    const migrations = resolveMigrationsFolder();
    try {
      await pool.query(await readFile(resolve(migrations, "0000_initial.sql"), "utf8"));
      await pool.query(`
        INSERT INTO sys_users (id, username, name, email)
          VALUES ('owner', 'owner', 'Owner', 'owner@example.test');
        INSERT INTO sys_departments (name, path) VALUES ('Knowledge', '1');
        INSERT INTO agent_model_connections (id, name, provider, base_url, account_id, gateway_id)
          VALUES ('gateway', 'Gateway', 'custom', 'https://example.test/v1', '', '');
        INSERT INTO agent_models (id, connection_id, name, display_name, type, enabled)
          VALUES ('embed-a', 'gateway', 'embed-a', '', 'embedding', true),
                 ('embed-b', 'gateway', 'embed-b', '', 'embedding', true),
                 ('rank', 'gateway', 'rank', '', 'rerank', true);
        INSERT INTO agent_knowledge_bases (
          name, description, dept_id, embedding_model_id, rerank_model_id, embedding_fingerprint,
          chunk_size, chunk_overlap, created_by, updated_by, updated_at
        ) VALUES
          ('Recent', '', 1, 'embed-a', 'rank', 'space-a', 500, 50, 'owner', 'owner', '2026-02-01'),
          ('Older', '', 1, 'embed-b', NULL, 'space-b', 500, 50, 'owner', 'owner', '2026-01-01');
      `);
      await pool.query(await readFile(resolve(migrations, "0001_knowledge_sections.sql"), "utf8"));

      const db = createDb(pool);
      const assignments = schema.agentModelAssignments;
      const nonLlm = {
        api: null,
        reasoningEffort: null,
        fallbackModelIds: [],
        attemptTimeoutMs: null,
        samplePercent: null,
      };
      expect(await db.select().from(assignments).orderBy(assignments.slot)).toEqual([
        { slot: "knowledgeEmbedding", modelId: "embed-a", ...nonLlm },
        { slot: "knowledgeRerank", modelId: "rank", ...nonLlm },
      ]);
      for (const slot of ["knowledgeEmbedding", "knowledgeRerank"] as const) {
        for (const invalid of [
          { api: "responses" },
          { reasoningEffort: "low" },
          { fallbackModelIds: ["embed-b"] },
          { attemptTimeoutMs: 1000 },
          { samplePercent: 10 },
        ] satisfies Partial<typeof assignments.$inferInsert>[]) {
          await expect(
            db.update(assignments).set(invalid).where(eq(assignments.slot, slot)),
          ).rejects.toMatchObject({ cause: { code: "23514" } });
        }
      }
      expect(
        (await pool.query("SELECT name, status FROM agent_knowledge_bases ORDER BY name")).rows,
      ).toEqual([
        { name: "Older", status: "needs_reindex" },
        { name: "Recent", status: "ready" },
      ]);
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
      expect(
        (
          await pool.query(
            "SELECT is_generated, udt_name FROM information_schema.columns WHERE table_name='agent_knowledge_chunks' AND column_name='search'",
          )
        ).rows,
      ).toEqual([{ is_generated: "NEVER", udt_name: "tsvector" }]);
      expect((await pool.query("SELECT vector_dims('[1,2,3]'::vector) AS dims")).rows).toEqual([
        { dims: 3 },
      ]);
    } finally {
      await pool.end();
    }
  });

  it("installs Copilot and enforces private Agent Automation ownership", async () => {
    await runDatabaseMigrations(databaseUrl);
    const pool = createDbPool(databaseUrl, { max: 1 });
    const db = createDb(pool);
    try {
      await pool.query(`
        INSERT INTO sys_users (id, username, name, email, service_account)
        VALUES ('owner', 'owner', 'Owner', 'owner@example.test', false);
      `);
      const definitions = await pool.query(
        "SELECT slug, tools FROM agent_definitions d JOIN agent_definition_versions v ON v.id=d.published_version_id WHERE is_builtin",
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
      await pool.query(`
        INSERT INTO agent_definitions (slug, name) VALUES ('reports','Reports');
        INSERT INTO agent_automations (name, user_id, agent_slug, cron_expression, timezone, prompt, delivery)
        VALUES ('Daily', 'owner', 'reports', '0 9 * * *', 'UTC', 'Briefing',
          '{"notice":{"enabled":true,"title":"Report"},"email":{"enabled":true}}');
      `);
      await expect(
        pool.query("UPDATE agent_automations SET trigger_type='once'"),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        pool.query("UPDATE agent_automations SET approval_timeout_minutes=10081"),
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
      await expect(pool.query("UPDATE agent_automations SET user_id = NULL")).rejects.toMatchObject(
        { code: "23502" },
      );
      await pool.query("DELETE FROM sys_users WHERE id='owner'");
      expect(await db.$count(schema.agentAutomations)).toBe(0);
      expect(await db.$count(schema.agentAutomationGrants)).toBe(0);
    } finally {
      await pool.end();
    }
  });

  it("enforces Model Assignment types, sampling and optional fallback after migration", async () => {
    const pool = createDbPool(databaseUrl, { max: 1 });
    const db = createDb(pool);
    const assignments = schema.agentModelAssignments;
    try {
      await runDatabaseMigrations(databaseUrl);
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
      await pool.end();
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
});
