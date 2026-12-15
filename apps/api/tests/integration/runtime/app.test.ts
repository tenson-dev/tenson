import { createRoute, z } from "@hono/zod-openapi";
import { createDbPool, schema } from "@workspace/db";
import {
  ALL_PERMISSION_CODES,
  EXPORT_BIZ_TYPE_VALUES,
  ERROR_CODES,
  errorResponseSchema,
} from "@workspace/shared";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createAppWithRuntime } from "../../../src/app";
import { createOpenApiDocument } from "../../../src/app-routes";
import { parseWorkerEnv } from "../../../src/env";
import { createBackgroundRuntime } from "../../../src/lib/background-runtime";
import { QUEUE_NAMES } from "../../../src/lib/bullmq";
import type { MailMessage } from "../../../src/lib/mail";
import {
  type ApiTestHarness,
  createApiTestHarness,
  createTestSession,
  TEST_BASE_URL,
  TEST_SECRET,
  waitForCondition,
} from "../../support/harness";

describe("apps/api HTTP seam integration (Testcontainers PG 17 + Redis 7)", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({ seed: true });
  });

  afterAll(async () => {
    await harness?.dispose();
  });

  it("returns 200 healthy from /api/health with real DB and Redis checks", async () => {
    const res = await harness.app.request("/api/health");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-request-id")).toBeTruthy();

    const body = (await res.json()) as {
      status: string;
      checks: { database: { ok: boolean }; redis: { ok: boolean } };
    };
    expect(body.status).toBe("ok");
    expect(body.checks.database.ok).toBe(true);
    expect(body.checks.redis.ok).toBe(true);
  });

  it("returns 503 degraded when database check fails", async () => {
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
      const res = await app.request("/api/health");
      expect(res.status).toBe(503);
      const body = (await res.json()) as {
        status: string;
        checks: { database: { ok: boolean }; redis: { ok: boolean } };
      };
      expect(body.status).toBe("degraded");
      expect(body.checks.database.ok).toBe(false);
      expect(body.checks.redis.ok).toBe(true);
    } finally {
      try {
        await closeRuntime?.();
      } finally {
        await brokenPool.end();
      }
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

  it("rejects reset mail without a public URL and continues delivering job alerts", async () => {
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
      const request = await createTestSession(harness.app).json(
        "/api/auth/forgot-password",
        "POST",
        { email },
      );
      expect(request.status).toBe(200);
      const queue = harness.jobsModule.queueRegistry.get(QUEUE_NAMES.MAIL)!;
      await waitForCondition(async () => (await queue.getFailedCount()) === 1);
      const [failed] = await queue.getFailed();
      expect(failed?.name).toBe("password-reset");
      expect(failed?.failedReason).toContain("APP_URL");

      await harness.mailQueue.addAlert({ subject: "Job failed", text: "Failure" }, 1);
      await waitForCondition(async () => (await queue.getCompletedCount()) === 1);
      expect(sent).toEqual([{ subject: "Job failed", text: "Failure", to: ["ops@example.com"] }]);
    } finally {
      await runtime.close();
    }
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
    expect(jobsClosing).toHaveBeenCalledBefore(mailClosing);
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
    expect(doc.paths["/api/health"]).toBeDefined();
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
  });
});
