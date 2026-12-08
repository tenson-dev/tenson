import { createRequire } from "node:module";
import { Writable } from "node:stream";

import { context, trace } from "@opentelemetry/api";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { REDACTED_VALUE, redactSensitiveText } from "@workspace/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createLogger } from "./lib/logger";
import { initTelemetry, type TelemetryHandle } from "./lib/telemetry";
import type { ApiTestHarness } from "./test-utils/harness";

function createMemoryLogSink() {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(chunk.toString("utf8"));
      callback();
    },
  });
  return {
    stream,
    clear() {
      chunks.length = 0;
    },
    records(): Array<Record<string, unknown>> {
      return chunks
        .flatMap((c) => c.split("\n"))
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    },
  };
}

describe("Spec 09-01 — Structured Pino logging, RequestLogContext, OTel tracing & Slow SQL", () => {
  const memoryExporter = new InMemorySpanExporter();
  const logSink = createMemoryLogSink();
  const testLogger = createLogger({
    level: "info",
    serviceName: "tanstack-admin-api-it",
    destination: logSink.stream,
  });

  let telemetry: TelemetryHandle;
  let harness: ApiTestHarness;

  beforeAll(async () => {
    telemetry = initTelemetry({
      serviceName: "tanstack-admin-api-it",
      spanExporter: memoryExporter,
      slowSqlThresholdMs: 30,
      registerEsmHook: false,
    });

    // In Vitest's Vite ModuleRunner, ESM `import("ioredis")` bypasses `module.register` hooks,
    // whereas CJS `require("ioredis")` triggers `require-in-the-middle` and populates Node's
    // `require.cache` with the instrumented `Redis.prototype` before `harness` loads `ioredis`.
    const nodeRequire = createRequire(import.meta.url);
    nodeRequire("ioredis");

    // Dynamically import harness AFTER initTelemetry so PgInstrumentation & IoredisInstrumentation patch drivers.
    const { createApiTestHarness, createTestSession, TEST_BASE_URL } =
      await import("./test-utils/harness");
    const { createAppWithRuntime } = await import("./app");
    const { createDb, createDbPool } = await import("@workspace/db");

    harness = await createApiTestHarness({ seed: true });

    const pgConnectionString = harness.pool.options.connectionString;
    if (!pgConnectionString) {
      throw new Error("Expected harness.pool.options.connectionString to be populated");
    }

    // Re-wrap harness pool with slow-SQL hook AND mount an app using our injectable testLogger.
    const slowPool = createDbPool(pgConnectionString, {
      slowQueryThresholdMs: 30,
      onSlowQuery(event) {
        testLogger.warn(
          {
            slowSql: true,
            durationMs: event.durationMs,
            thresholdMs: event.thresholdMs,
            statement: redactSensitiveText(event.sql),
          },
          "Slow SQL query detected",
        );
      },
    });

    const slowDb = createDb(slowPool);
    const prevDispose = harness.dispose;
    const customApp = createAppWithRuntime({
      pool: slowPool,
      db: slowDb,
      redis: harness.redis,
      auth: harness.auth,
      authzService: harness.authzService,
      fieldCryptoKeyRing: harness.fieldCryptoKeyRing,
      logger: testLogger,
    });

    // Add a temporary route for deterministic Slow SQL + transaction + Redis testing
    customApp.app.get("/api/test-observability/slow-tx", async (c) => {
      await harness.redis.set("test:obs:ping", "pong", "EX", 10);
      await slowDb.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_sleep(0.06), ${"secret_bind_param_never_logged"} AS marker`);
      });
      return c.json({ ok: true });
    });

    harness = {
      ...harness,
      pool: slowPool,
      db: slowDb,
      app: customApp.app,
      async signIn(username, password, signInOptions) {
        const res = await customApp.app.request("/api/auth/sign-in/username", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: TEST_BASE_URL,
            "x-forwarded-for": signInOptions?.ip ?? "198.51.100.42",
          },
          body: JSON.stringify({ username, password }),
        });
        if (res.status !== 200) {
          throw new Error(`Sign-in failed with HTTP ${res.status}`);
        }
        return createTestSession(customApp.app, res.headers.getSetCookie());
      },
      async dispose() {
        await customApp.close().catch(() => undefined);
        await slowPool.end().catch(() => undefined);
        await prevDispose();
      },
    };
  });

  afterAll(async () => {
    await harness?.dispose();
    await telemetry?.shutdown();
  });

  beforeEach(() => {
    memoryExporter.reset();
    logSink.clear();
  });

  it("emits X-Request-Id, redacted JSON request logs with userId & traceId/spanId, and HTTP -> PG -> Redis spans", async () => {
    const adminSession = await harness.signIn("admin", "Admin123!");
    logSink.clear();
    memoryExporter.reset();

    const response = await adminSession.request("/api/users", {
      headers: {
        authorization: "Bearer sensitive-request-auth-token",
        cookie: `${adminSession.cookie}; extra_secret=should_be_redacted`,
      },
    });

    expect(response.status).toBe(200);
    const requestId = response.headers.get("x-request-id");
    expect(requestId).toBeTruthy();

    await telemetry.flush();

    const records = logSink.records();
    const requestLog = records.find(
      (entry) => entry.msg === "HTTP request completed" && entry.path === "/api/users",
    );
    expect(requestLog).toBeDefined();
    expect(requestLog?.requestId).toBe(requestId);
    expect(requestLog?.method).toBe("GET");
    expect(requestLog?.path).toBe("/api/users");
    expect(requestLog?.status).toBe(200);
    expect(typeof requestLog?.durationMs).toBe("number");
    expect(typeof requestLog?.userId).toBe("string");
    expect(requestLog?.impersonatedBy).toBeNull();
    expect(typeof requestLog?.traceId).toBe("string");
    expect(typeof requestLog?.spanId).toBe("string");

    const serializedLogs = JSON.stringify(records);
    expect(serializedLogs).not.toContain("sensitive-request-auth-token");
    expect(serializedLogs).not.toContain("should_be_redacted");
    expect(serializedLogs).not.toContain("Admin123!");

    const spans = memoryExporter.getFinishedSpans();
    expect(spans.length).toBeGreaterThan(0);

    const hasPgSpan = spans.some(
      (span) =>
        (span.attributes["db.system"] ?? span.attributes["db.system.name"]) === "postgresql",
    );
    const hasRedisSpan = spans.some(
      (span) => (span.attributes["db.system"] ?? span.attributes["db.system.name"]) === "redis",
    );
    expect(hasPgSpan).toBe(true);
    expect(hasRedisSpan).toBe(true);
  });

  it("captures Slow SQL inside db.transaction() without bind params, tags OTel span with db.slow, and logs traceId", async () => {
    const response = await harness.app.request("/api/test-observability/slow-tx");
    expect(response.status).toBe(200);
    const requestId = response.headers.get("x-request-id");
    expect(requestId).toBeTruthy();

    await telemetry.flush();

    const records = logSink.records();
    const slowSqlLogs = records.filter((entry) => entry.slowSql === true);
    expect(slowSqlLogs.length).toBe(1);

    const slowLog = slowSqlLogs[0];
    expect(slowLog?.requestId).toBe(requestId);
    expect(slowLog?.thresholdMs).toBe(30);
    expect(typeof slowLog?.durationMs).toBe("number");
    expect(Number(slowLog?.durationMs)).toBeGreaterThanOrEqual(30);
    expect(String(slowLog?.statement)).toContain("pg_sleep");
    expect(typeof slowLog?.traceId).toBe("string");
    expect(typeof slowLog?.spanId).toBe("string");
    expect(JSON.stringify(slowLog)).not.toContain("secret_bind_param_never_logged");

    const spans = memoryExporter.getFinishedSpans();
    const slowSpan = spans.find((span) => span.attributes["db.slow"] === true);
    expect(slowSpan).toBeDefined();
    expect(slowSpan?.attributes["db.slow_threshold_ms"]).toBe(30);
    expect(Number(slowSpan?.attributes["db.duration_ms"])).toBeGreaterThanOrEqual(30);
    expect(JSON.stringify(slowSpan?.attributes)).not.toContain("secret_bind_param_never_logged");
  });

  it("deduplicates direct pool.query() slow SQL so it reports once and injects traceId inside active span", async () => {
    const tracer = trace.getTracer("it-direct-query");
    const span = tracer.startSpan("direct-pool-query-test");
    await context.with(trace.setSpan(context.active(), span), async () => {
      await harness.pool.query("SELECT pg_sleep(0.05), $1::text AS secret_col", [
        "never_leak_this_bind_value",
      ]);
    });
    span.end();

    await telemetry.flush();

    const slowSqlLogs = logSink.records().filter((entry) => entry.slowSql === true);
    expect(slowSqlLogs.length).toBe(1);
    expect(slowSqlLogs[0]?.traceId).toBe(span.spanContext().traceId);
    expect(slowSqlLogs[0]?.spanId).toBe(span.spanContext().spanId);
    expect(JSON.stringify(slowSqlLogs[0])).not.toContain("never_leak_this_bind_value");

    // Verify WeakSet guard: checking out the same pooled client twice never double-reports
    logSink.clear();
    const client1 = await harness.pool.connect();
    try {
      await client1.query("SELECT pg_sleep(0.05)");
    } finally {
      client1.release();
    }
    const client2 = await harness.pool.connect();
    try {
      await client2.query("SELECT pg_sleep(0.05)");
    } finally {
      client2.release();
    }
    expect(logSink.records().filter((entry) => entry.slowSql === true).length).toBe(2);
  });

  it("redacts sensitive values passed to logger even if key is dynamically named", () => {
    testLogger.info(
      {
        smtpPassword: "secret-smtp-value",
        custom_token: "secret-custom-token",
      },
      "manual log check",
    );
    const [last] = logSink.records().slice(-1);
    expect(last?.smtpPassword).toBe(REDACTED_VALUE);
    expect(last?.custom_token).toBe(REDACTED_VALUE);
  });
});
