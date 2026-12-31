import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { createRoute, z } from "@hono/zod-openapi";
import { createDbPool, schema, withDataScope } from "@tenson/db";
import {
  ALL_PERMISSION_CODES,
  EXPORT_BIZ_TYPE_VALUES,
  ERROR_CODES,
  FILE_BIZ_TYPES,
  FILE_STATUSES,
  hasPermissions,
  PERMISSIONS,
  errorResponseSchema,
} from "@tenson/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createAppWithRuntime } from "../../../src/app";
import { createOpenApiDocument } from "../../../src/app-routes";
import { parseWorkerEnv } from "../../../src/env";
import { QUEUE_NAMES } from "../../../src/lib/infra/bullmq";
import type { MailMessage } from "../../../src/lib/infra/mail";
import { entities as attachmentEntities } from "../../../src/lib/runtime/attachments";
import { createBackgroundRuntime } from "../../../src/lib/runtime/background-runtime";
import { createAgentModelSource } from "../../../src/modules/agent/models/runtime";
import { preparePasswordReset } from "../../../src/modules/sessions/reset-mail";
import { createS3ObjectStorageClient } from "../../../src/modules/storage";
import {
  type ApiTestHarness,
  createApiTestHarness,
  TEST_BASE_URL,
  TEST_SECRET,
  waitForCondition,
} from "../../support/harness";
import { type RustFsTestContainer, startRustFsTestContainer } from "../../support/rustfs";

describe("apps/api HTTP seam integration (Testcontainers PG 17 + Redis 7)", () => {
  let harness: ApiTestHarness;
  let rustfs: RustFsTestContainer;

  beforeAll(async () => {
    rustfs = await startRustFsTestContainer();
    harness = await createApiTestHarness({
      seed: true,
      objectStorage: createS3ObjectStorageClient(rustfs.config),
    });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
    await rustfs?.stop();
  });

  it("returns 200 ready from /readyz with PostgreSQL, Redis, and the private S3 bucket", async () => {
    const res = await harness.app.request("/readyz");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-request-id")).toBeTruthy();

    const body = (await res.json()) as {
      status: string;
      checks: { database: { ok: boolean }; redis: { ok: boolean }; objectStorage: { ok: boolean } };
    };
    expect(body.status).toBe("ok");
    expect(body.checks.database.ok).toBe(true);
    expect(body.checks.redis.ok).toBe(true);
    expect(body.checks.objectStorage.ok).toBe(true);
  });

  it("remains live and returns sanitized readiness when PostgreSQL is unreachable", async () => {
    const brokenPool = createDbPool("postgresql://bad:bad@127.0.0.1:1/bad", {
      connectionTimeoutMillis: 1000,
    });
    let closeRuntime: (() => Promise<void>) | undefined;
    try {
      const { app, close } = createAppWithRuntime({
        pool: brokenPool,
        redis: harness.redis,
        authSecret: TEST_SECRET,
        appUrl: TEST_BASE_URL,
      });
      closeRuntime = close;
      expect((await app.request("/livez")).status).toBe(200);
      const res = await app.request("/readyz");
      expect(res.status).toBe(503);
      const body = (await res.json()) as {
        status: string;
        checks: { database: { ok: boolean }; redis: { ok: boolean } };
      };
      expect(body.status).toBe("degraded");
      expect(body.checks.database.ok).toBe(false);
      expect(body.checks.database).toEqual({ ok: false, latencyMs: expect.any(Number) });
      expect(body.checks.redis.ok).toBe(true);
    } finally {
      try {
        await closeRuntime?.();
      } finally {
        await brokenPool.end();
      }
    }
  });

  it("separates process liveness, readiness and their rate limits during an S3 failure and drain", async () => {
    const { app, close, markDraining } = createAppWithRuntime({
      pool: harness.pool,
      redis: harness.redis,
      authSecret: TEST_SECRET,
      appUrl: TEST_BASE_URL,
      objectStorage: createS3ObjectStorageClient({
        ...rustfs.config,
        bucket: "missing-probe-bucket",
      }),
      production: true,
    });
    try {
      const ready = await app.request("/readyz");
      expect(ready.status).toBe(503);
      expect(ready.headers.get("cache-control")).toBe("no-store");
      expect(await ready.json()).toMatchObject({
        status: "degraded",
        checks: { objectStorage: { ok: false }, database: { ok: true }, redis: { ok: true } },
      });
      markDraining();
      const draining = await app.request("/readyz");
      expect(draining.status).toBe(503);
      expect(await draining.json()).toMatchObject({ status: "draining" });
      for (let i = 0; i < 60; i++) expect((await app.request("/livez")).status).toBe(200);
      const limited = await app.request("/livez");
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
      expect((await app.request("/readyz")).status).toBe(503);
    } finally {
      await close();
    }
  });

  it("protects both production documentation endpoints with a Super Admin Session unless opened explicitly", async () => {
    const deps = {
      pool: harness.pool,
      redis: harness.redis,
      authSecret: TEST_SECRET,
      appUrl: TEST_BASE_URL,
      production: true,
    };
    const protectedDocs = createAppWithRuntime(deps);
    const publicDocs = createAppWithRuntime({ ...deps, openapiPublic: true });
    try {
      const admin = await harness.signIn("admin", "Admin123!");
      await harness.createUser({
        username: "docs_user",
        name: "Doc Reader",
        email: "docs-user@example.com",
        password: "Test123!",
      });
      const user = await harness.signIn("docs_user", "Test123!");
      for (const path of ["/doc", "/reference"]) {
        expect((await protectedDocs.app.request(path)).status).toBe(401);
        expect((await protectedDocs.app.request(path, { headers: user.headers })).status).toBe(403);
        const authorized = await protectedDocs.app.request(path, { headers: admin.headers });
        expect(authorized.status).toBe(200);
        expect(authorized.headers.get("cache-control")).toBe("no-store");
        expect((await publicDocs.app.request(path)).status).toBe(200);
      }
    } finally {
      await Promise.all([protectedDocs.close(), publicDocs.close()]);
    }
  });

  it("returns unified error JSON for 404 routes and unhandled 500 errors", async () => {
    const notFoundRes = await harness.app.request("/api/does-not-exist");
    expect(notFoundRes.status).toBe(404);
    const notFoundBody = errorResponseSchema.parse(await notFoundRes.json());
    expect(notFoundBody.code).toBe(ERROR_CODES.NOT_FOUND);
    expect(notFoundBody.requestId).toBeTruthy();

    const { app: failingApp, close } = createAppWithRuntime({
      pool: harness.pool,
      redis: harness.redis,
      authSecret: TEST_SECRET,
      appUrl: TEST_BASE_URL,
    });
    try {
      failingApp.get("/api/test-boom", () => {
        throw new Error("unexpected boom");
      });

      const validatedRoute = createRoute({
        method: "get",
        path: "/api/test-validated",
        request: {
          query: z.object({
            page: z.coerce.number().int().min(1),
          }),
        },
        responses: {
          200: {
            description: "ok",
            content: {
              "application/json": {
                schema: z.object({ ok: z.boolean() }),
              },
            },
          },
        },
      });
      failingApp.openapi(validatedRoute, (c) => c.json({ ok: true }, 200));

      const errorRes = await failingApp.request("/api/test-boom");
      expect(errorRes.status).toBe(500);
      const errorBody = errorResponseSchema.parse(await errorRes.json());
      expect(errorBody.code).toBe(ERROR_CODES.INTERNAL_ERROR);
      expect(errorBody.requestId).toBeTruthy();

      const invalidRes = await failingApp.request("/api/test-validated?page=0");
      expect(invalidRes.status).toBe(400);
      const invalidBody = errorResponseSchema.parse(await invalidRes.json());
      expect(invalidBody.code).toBe(ERROR_CODES.VALIDATION_ERROR);
      expect(invalidBody.requestId).toBeTruthy();
      expect(invalidBody.details).toBeTruthy();
    } finally {
      await close();
    }
  });

  it("requires a public URL for password resets but still sends an external Scheduled Job summary", async () => {
    const env = parseWorkerEnv({
      DATABASE_URL: harness.databaseUrl,
      REDIS_URL: harness.redisUri,
      AUTH_SECRET: TEST_SECRET,
      JOB_ALERT_EMAIL_TO: "ops@example.com",
    });
    const sent: MailMessage[] = [];
    const runtime = createBackgroundRuntime({
      db: harness.db,
      redis: harness.redis,
      fieldCryptoKeyRing: harness.fieldCryptoKeyRing,
      authSecret: env.AUTH_SECRET,
      appUrl: env.APP_URL,
      mail: {
        provider: "smtp",
        degraded: false,
        async sendMail(message) {
          sent.push(message);
          return { delivered: true, provider: "smtp", degraded: false };
        },
      },
    });
    try {
      await runtime.startWorkers(env);
      const email = "recovery@example.com";
      await harness.createUser({ username: "recovery", name: "User", password: "Test123!", email });
      // A separate Worker may lack the public URL even when the issuing API is configured.
      const delivery = await preparePasswordReset(harness.db, TEST_SECRET, email, {
        locale: "zh-CN",
        timezone: "UTC",
      });
      await harness.mailQueue.addPasswordReset(delivery!);
      const queue = harness.jobsModule.queueRegistry.get(QUEUE_NAMES.MAIL)!;
      await waitForCondition(async () => (await queue.getFailedCount()) === 1);
      const [failed] = await queue.getFailed();
      expect(failed?.name).toBe("password-reset");
      expect(failed?.failedReason).toContain("APP_URL");

      expect(sent).toHaveLength(0);
      await runtime.domainEventBus.publish("job.failed", {
        jobId: 1,
        jobName: "Report",
        jobGroup: "ops",
        handlerKey: "test.fail",
        triggerType: "SCHEDULED",
        logId: 1,
        attemptsMade: 1,
        maxAttempts: 1,
        failedAt: "2026-12-31T00:00:00.000Z",
        errorMessage: "private",
        errorStack: "private",
      });
      await waitForCondition(() => sent.length === 1);
      expect(sent).toMatchObject([
        { to: ["ops@example.com"], subject: expect.stringContaining("Report") },
      ]);
      expect(sent[0]?.text).not.toMatch(/private|http/);
    } finally {
      await runtime.close();
    }
  });

  it("drains Agent Automations before closing Workers that consume their output", async () => {
    const runtime = createBackgroundRuntime({
      db: harness.db,
      redis: harness.redis,
      fieldCryptoKeyRing: harness.fieldCryptoKeyRing,
      agent: createAgentModelSource(harness),
    });
    const automations = vi.spyOn(runtime.agentAutomations!, "close");
    const approvals = vi.spyOn(runtime.approvals!, "close");
    const exports = vi.spyOn(runtime.exportsModule, "close");
    const webhooks = vi.spyOn(runtime.webhooksModule, "close");
    const mail = vi.spyOn(runtime.mailQueue, "close");
    const closing = runtime.close();
    expect(runtime.close()).toBe(closing);
    await closing;
    expect(automations).toHaveBeenCalledTimes(1);
    expect(automations).toHaveBeenCalledBefore(approvals);
    expect(approvals).toHaveBeenCalledBefore(exports);
    expect(automations).toHaveBeenCalledBefore(webhooks);
    expect(automations).toHaveBeenCalledBefore(mail);
  });

  it("closes the real background modules in order and shares one shutdown promise", async () => {
    const runtime = createBackgroundRuntime({
      db: harness.db,
      redis: harness.redis,
      fieldCryptoKeyRing: harness.fieldCryptoKeyRing,
    });
    const exportGate = Promise.withResolvers<void>();
    const closeExports = runtime.exportsModule.close.bind(runtime.exportsModule);
    const exportsClosing = vi.spyOn(runtime.exportsModule, "close").mockImplementation(async () => {
      await exportGate.promise;
      await closeExports();
    });
    const auditClosing = vi.spyOn(runtime.agentAudit, "close");
    const evaluationsClosing = vi.spyOn(runtime.evaluations, "close");
    const meteringClosing = vi.spyOn(runtime.metering, "close");
    const jobsClosing = vi.spyOn(runtime.jobsModule, "close");
    const mailClosing = vi.spyOn(runtime.mailQueue, "close");
    const eventsClosing = vi.spyOn(runtime.eventHub, "close");
    const storageClosing = vi.spyOn(runtime.objectStorage, "close");

    const closing = runtime.close();
    try {
      expect(runtime.close()).toBe(closing);
      expect(exportsClosing).toHaveBeenCalledTimes(1);
      expect(jobsClosing).not.toHaveBeenCalled();
      expect(eventsClosing).not.toHaveBeenCalled();
    } finally {
      exportGate.resolve();
      await closing;
    }

    expect(jobsClosing).toHaveBeenCalledTimes(1);
    expect(eventsClosing).toHaveBeenCalledTimes(1);
    expect(storageClosing).toHaveBeenCalledTimes(1);
    expect(auditClosing).toHaveBeenCalledBefore(meteringClosing);
    expect(evaluationsClosing).toHaveBeenCalledBefore(meteringClosing);
    expect(jobsClosing).toHaveBeenCalledBefore(meteringClosing);
    expect(meteringClosing).toHaveBeenCalledBefore(mailClosing);
    expect(mailClosing).toHaveBeenCalledBefore(eventsClosing);
    expect(eventsClosing).toHaveBeenCalledBefore(storageClosing);
  });

  it("still closes SSE and object storage if the mail queue fails to close", async () => {
    const runtime = createBackgroundRuntime({
      db: harness.db,
      redis: harness.redis,
      fieldCryptoKeyRing: harness.fieldCryptoKeyRing,
    });
    vi.spyOn(runtime.mailQueue, "close").mockRejectedValue(new Error("mail close failed"));
    const eventsClosing = vi.spyOn(runtime.eventHub, "close");
    const storageClosing = vi.spyOn(runtime.objectStorage, "close");

    await runtime.close();

    expect(eventsClosing).toHaveBeenCalledOnce();
    expect(storageClosing).toHaveBeenCalledOnce();
  });

  it("exposes OpenAPI 3.1 JSON at /doc and Scalar API docs HTML at /reference", async () => {
    const docRes = await harness.app.request("/doc");
    expect(docRes.status).toBe(200);
    const doc = (await docRes.json()) as {
      openapi: string;
      paths: Record<string, unknown>;
    };
    expect(doc.openapi).toMatch(/^3\.1\./);
    expect(doc.paths["/readyz"]).toBeDefined();
    expect(doc.paths["/api/agents/models"]).toBeDefined();
    expect(doc.paths["/api/metering/quotas"]).toBeDefined();
    expect(doc).toEqual(createOpenApiDocument({ includeDemoModules: false }));
    expect(doc.paths["/api/attachment-examples"]).toBeUndefined();
    expect(Object.keys(doc.paths).filter((path) => path.startsWith("/api/projects/"))).toEqual([]);
    expect(doc).toMatchObject({
      components: {
        schemas: {
          ExportJobItem: { properties: { bizType: { enum: EXPORT_BIZ_TYPE_VALUES } } },
        },
      },
      paths: {
        "/api/users/import/template": {
          get: {
            responses: {
              200: {
                content: {
                  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
                    schema: { format: "binary" },
                  },
                },
              },
            },
          },
        },
        "/api/users/export": {
          post: {
            responses: {
              200: {
                content: {
                  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": {
                    schema: { format: "binary" },
                  },
                },
              },
            },
          },
        },
      },
    });

    const refRes = await harness.app.request("/reference");
    expect(refRes.status).toBe(200);
    const html = await refRes.text();
    expect(html.toLowerCase()).toContain("scalar");
  });

  it("migrates and seeds only production business modules by default, excluding demo attachment examples", async () => {
    const relation = await harness.pool.query(
      "SELECT to_regclass('test_excel_projects') AS excel_name, to_regclass('example_attachment_records') AS demo_name",
    );
    expect(relation.rows).toEqual([{ excel_name: null, demo_name: null }]);
    const seeded = await harness.db
      .select({ code: schema.sysPermissions.code })
      .from(schema.sysPermissions);
    for (const codes of [seeded.map(({ code }) => code), ALL_PERMISSION_CODES]) {
      expect(codes).not.toContain("example:attachment:read");
      expect(codes.some((code) => code.startsWith("example:project:"))).toBe(false);
    }
    expect(EXPORT_BIZ_TYPE_VALUES).not.toContain("projects");

    // Core File listing and leaf Department deletion succeed without the optional demo table
    const admin = await harness.signIn("admin", "Admin123!");
    const filesRes = await admin.request("/api/files");
    expect(filesRes.status).toBe(200);

    const createdDept = await admin.json("/api/departments", "POST", {
      parentId: harness.seeded!.rootDepartment.id,
      name: "无示例表可删子部门",
    });
    expect(createdDept.status).toBe(201);
    const deptId = ((await createdDept.json()) as { id: number }).id;
    const deleteDeptRes = await admin.request(`/api/departments/${deptId}`, { method: "DELETE" });
    expect(deleteDeptRes.status).toBe(200);

    const demoDoc = createOpenApiDocument({ includeDemoModules: true }) as {
      paths: Record<string, unknown>;
    };
    expect(demoDoc.paths["/api/attachment-examples"]).toBeDefined();

    // Non-demo business attachment entities remain queryable & downloadable when demo modules are disabled
    const objectKey = "general_attachment/2026/12/15/contract-test.txt";
    await harness.objectStorage.putObject({
      key: objectKey,
      body: "contract-body-content",
      contentType: "text/plain",
    });
    const [fileRow] = await harness.db
      .insert(schema.sysFiles)
      .values({
        bizType: FILE_BIZ_TYPES.GENERAL_ATTACHMENT,
        objectKey,
        originalName: "contract.txt",
        mimeType: "text/plain",
        sizeBytes: 21,
        status: FILE_STATUSES.READY,
        deptId: harness.seeded!.rootDepartment.id,
        createdBy: harness.seeded!.superAdminUserId,
      })
      .returning({ id: schema.sysFiles.id });
    await harness.db.insert(schema.sysAttachments).values({
      fileId: fileRow!.id,
      entityType: "business_contract",
      entityId: harness.seeded!.superAdminUserId,
      field: "body",
      sortOrder: 0,
      linkedBy: harness.seeded!.superAdminUserId,
    });

    attachmentEntities.push({
      entityType: "business_contract",
      detailPath: "/biz/contracts",
      fields: { body: true },
      visibleRecords(db, actor) {
        const canRead = hasPermissions(
          actor.permissions,
          actor.isSuperAdmin,
          PERMISSIONS.SYSTEM_USER_LIST,
        );
        return db
          .select({
            entityId: sql<string>`${schema.sysUsers.id}::text`.as("visible_record_id"),
            recordNo: sql<string>`'CONTRACT-2026-001'`.as("visible_record_no"),
          })
          .from(schema.sysUsers)
          .where(
            canRead
              ? withDataScope(
                  { deptId: schema.sysUsers.deptId, createdBy: schema.sysUsers.createdBy },
                  actor,
                )
              : sql`false`,
          )
          .as("visible_records");
      },
      summary(recordNo) {
        return { entityName: "Contract", recordNo, fieldNames: { body: "Body" } };
      },
    });
    try {
      const searchRes = await admin.request("/api/files?keyword=CONTRACT-2026-001");
      expect(searchRes.status).toBe(200);
      const searchBody = (await searchRes.json()) as { items: { id: number }[]; total: number };
      expect(searchBody.total).toBe(1);
      expect(searchBody.items[0]?.id).toBe(fileRow!.id);

      const detailRes = await admin.request(`/api/files/${fileRow!.id}`);
      expect(detailRes.status).toBe(200);
      const detailBody = (await detailRes.json()) as {
        references: { recordNo: string; entityName: string }[];
      };
      expect(detailBody.references).toEqual([
        expect.objectContaining({ recordNo: "CONTRACT-2026-001", entityName: "Contract" }),
      ]);

      const downloadRes = await admin.request(`/api/files/${fileRow!.id}/download-url`);
      expect(downloadRes.status).toBe(200);
      const { downloadUrl } = (await downloadRes.json()) as { downloadUrl: string };
      const fetched = await fetch(downloadUrl);
      expect(fetched.status).toBe(200);
      expect(await fetched.text()).toBe("contract-body-content");
    } finally {
      attachmentEntities.pop();
    }
  });

  it("queries a scaffolded existing-schema numeric/decimal module by keyword on PostgreSQL 17 without operator errors", async () => {
    const repoRoot = resolve(import.meta.dirname, "../../../../..");
    const tmpRoot = mkdtempSync(resolve(tmpdir(), "plop-pg-numeric-"));
    try {
      const schemaRel = "packages/db/src/schema/review-invoices.ts";
      mkdirSync(resolve(tmpRoot, "packages/db/src/schema"), { recursive: true });
      mkdirSync(resolve(tmpRoot, "apps/api/src"), { recursive: true });
      writeFileSync(
        resolve(tmpRoot, schemaRel),
        `
        import { decimal, doublePrecision, numeric, pgTable, real, serial, text, timestamp } from "drizzle-orm/pg-core";
        export const reviewInvoices = pgTable("review_invoices", {
          id: serial("id").primaryKey(),
          invoiceNo: text("invoice_no").notNull().unique(),
          listPrice: numeric("list_price", { precision: 12, scale: 2 }).notNull().unique(),
          grossAmount: decimal("gross_amount", { precision: 12, scale: 2 }),
          unitPrice: numeric("unit_price", { precision: 12, scale: 2, mode: "number" }).notNull().unique(),
          discountRate: real("discount_rate"),
          taxTotal: doublePrecision("tax_total"),
          createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
          updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
        });
      `,
      );

      execFileSync(
        "node",
        [
          resolve(repoRoot, "tooling/plop/bin.mjs"),
          "--dest",
          tmpRoot,
          "--name",
          "reviewInvoices",
          "--label",
          "复核发票",
          "--labelEn",
          "Review invoice",
          "--labelJa",
          "レビュー請求書",
          "--group",
          "biz",
          "--schemaSource",
          "existing",
          "--sourceSchemaFile",
          schemaRel,
          "--wireIntegrationPoints",
          "false",
          "--runRouteGen",
          "false",
        ],
        { cwd: repoRoot, stdio: "pipe" },
      );

      await harness.pool.query(`
        CREATE TABLE "review_invoices" (
          "id" serial PRIMARY KEY,
          "invoice_no" text NOT NULL UNIQUE,
          "list_price" numeric(12, 2) NOT NULL UNIQUE,
          "gross_amount" numeric(12, 2),
          "unit_price" numeric(12, 2) NOT NULL UNIQUE,
          "discount_rate" real,
          "tax_total" double precision,
          "created_at" timestamptz NOT NULL DEFAULT now(),
          "updated_at" timestamptz NOT NULL DEFAULT now()
        )
      `);
      await harness.pool.query(
        `INSERT INTO "review_invoices" ("invoice_no", "list_price", "gross_amount", "unit_price", "discount_rate", "tax_total")
         VALUES ($1, $2, $3, $4, $5, $6)`,
        ["INV-2026-01", "199.50", "210.00", 99.25, 0.1, 10.5],
      );

      const apiDir = resolve(tmpRoot, "apps/api");
      symlinkSync(resolve(repoRoot, "apps/api/src/lib"), resolve(apiDir, "src/lib"), "junction");
      symlinkSync(
        resolve(repoRoot, "apps/api/src/middlewares"),
        resolve(apiDir, "src/middlewares"),
        "junction",
      );
      symlinkSync(
        resolve(repoRoot, "apps/api/node_modules"),
        resolve(apiDir, "node_modules"),
        "junction",
      );

      const modDir = resolve(apiDir, "src/modules/review-invoices");
      writeFileSync(
        resolve(modDir, "db-shim.ts"),
        `import * as db from "@tenson/db";
import { reviewInvoices } from "../../../../../packages/db/src/schema/review-invoices";
export * from "@tenson/db";
export const schema = { ...db.schema, reviewInvoices };
`,
      );
      const servicePath = resolve(modDir, "service.ts");
      writeFileSync(
        servicePath,
        readFileSync(servicePath, "utf8").replace('from "@tenson/db"', 'from "./db-shim.ts"'),
      );

      const { createReviewInvoiceService } = (await import(pathToFileURL(servicePath).href)) as {
        createReviewInvoiceService: (db: typeof harness.db) => {
          list: (input: {
            page: number;
            pageSize: number;
            keyword?: string;
            sortBy: "createdAt";
            sortOrder: "desc";
          }) => Promise<{
            total: number;
            items: Array<{
              invoiceNo: string;
              listPrice: string;
              grossAmount: string | null;
              unitPrice: number;
            }>;
          }>;
        };
      };

      const service = createReviewInvoiceService(harness.db);
      const all = await service.list({
        page: 1,
        pageSize: 20,
        sortBy: "createdAt",
        sortOrder: "desc",
      });
      expect(all.total).toBe(1);
      const filtered = await service.list({
        page: 1,
        pageSize: 20,
        keyword: "INV-2026-01",
        sortBy: "createdAt",
        sortOrder: "desc",
      });
      expect(filtered.total).toBe(1);
      expect(filtered.items[0]).toMatchObject({
        invoiceNo: "INV-2026-01",
        listPrice: "199.50",
        grossAmount: "210.00",
        unitPrice: 99.25,
      });
    } finally {
      await harness.pool.query('DROP TABLE IF EXISTS "review_invoices"');
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
