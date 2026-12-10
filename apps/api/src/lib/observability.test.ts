import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Writable } from "node:stream";

import { trace } from "@opentelemetry/api";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { REDACTED_VALUE } from "@workspace/shared";
import { afterEach, describe, expect, it } from "vitest";

import {
  createLogger,
  findWorkspaceEnvFile,
  getRequestLogContext,
  initTelemetry,
  loadWorkspaceEnvFile,
  parseOtlpHeaders,
  runWithRequestLogContext,
  setRequestLogActor,
} from "./observability";

function createMemoryLogStream() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString("utf8"));
      callback();
    },
  });
  return {
    stream,
    readRecords(): Array<Record<string, unknown>> {
      return lines
        .flatMap((chunk) => chunk.split("\n"))
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
    },
  };
}

describe("Observability unit tests (env discovery, logger redaction/context, telemetry)", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("discovers workspace .env by walking upward from nested src/ or dist/ directories without overwriting existing env vars", () => {
    const root = mkdtempSync(join(tmpdir(), "env-discovery-"));
    tempDirs.push(root);

    writeFileSync(join(root, "pnpm-workspace.yaml"), "packages:\n  - apps/*\n");
    writeFileSync(
      join(root, ".env"),
      "TEST_ENV_DISCOVERY_NEW=from_dotenv\nTEST_ENV_DISCOVERY_KEEP=from_dotenv\n",
    );
    const nestedDist = join(root, "apps", "api", "dist", "scripts");
    mkdirSync(nestedDist, { recursive: true });

    const found = findWorkspaceEnvFile([nestedDist]);
    expect(found).toBe(join(root, ".env"));

    const previousNew = process.env.TEST_ENV_DISCOVERY_NEW;
    const previousKeep = process.env.TEST_ENV_DISCOVERY_KEEP;
    delete process.env.TEST_ENV_DISCOVERY_NEW;
    process.env.TEST_ENV_DISCOVERY_KEEP = "from_shell";

    try {
      loadWorkspaceEnvFile([nestedDist]);
      expect(process.env.TEST_ENV_DISCOVERY_NEW).toBe("from_dotenv");
      expect(process.env.TEST_ENV_DISCOVERY_KEEP).toBe("from_shell");
    } finally {
      if (previousNew === undefined) delete process.env.TEST_ENV_DISCOVERY_NEW;
      else process.env.TEST_ENV_DISCOVERY_NEW = previousNew;

      if (previousKeep === undefined) delete process.env.TEST_ENV_DISCOVERY_KEEP;
      else process.env.TEST_ENV_DISCOVERY_KEEP = previousKeep;
    }
  });

  it("redacts standard fields, dynamic sensitive keys, and error messages/stacks while injecting RequestLogContext", () => {
    const sink = createMemoryLogStream();
    const log = createLogger({ level: "info", serviceName: "unit-test", destination: sink.stream });

    runWithRequestLogContext({ requestId: "req-123", userId: null, impersonatedBy: null }, () => {
      setRequestLogActor({ userId: "user-42", impersonatedBy: "admin-1" });
      expect(getRequestLogContext()).toEqual({
        requestId: "req-123",
        userId: "user-42",
        impersonatedBy: "admin-1",
      });

      const err = Object.assign(
        new Error(
          "Connection failed postgres://admin:super_secret_pw@db:5432/app Bearer jwt.abc.123",
        ),
        {
          config: {
            headers: {
              authorization: "Bearer top-secret-token",
            },
          },
          smtpPassword: "plain-smtp-password",
        },
      );

      log.info(
        {
          password: "user-password-123",
          smtpPassword: "dynamic-smtp-secret",
          custom_secret: "dynamic-custom-secret",
          req: {
            headers: {
              authorization: "Bearer header-secret",
              cookie: "session=cookie-secret",
            },
          },
          nested: {
            phone: "13812348888",
            phoneMasked: "138****8888",
          },
          err,
        },
        "Sensitive test message with Bearer inline_msg_secret",
      );
    });

    const [record] = sink.readRecords();
    expect(record).toBeDefined();
    expect(record?.requestId).toBe("req-123");
    expect(record?.userId).toBe("user-42");
    expect(record?.impersonatedBy).toBe("admin-1");
    expect(record?.service).toBe("unit-test");

    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain("user-password-123");
    expect(serialized).not.toContain("dynamic-smtp-secret");
    expect(serialized).not.toContain("dynamic-custom-secret");
    expect(serialized).not.toContain("header-secret");
    expect(serialized).not.toContain("cookie-secret");
    expect(serialized).not.toContain("super_secret_pw");
    expect(serialized).not.toContain("jwt.abc.123");
    expect(serialized).not.toContain("top-secret-token");
    expect(serialized).not.toContain("plain-smtp-password");
    expect(serialized).not.toContain("13812348888");
    expect(serialized).not.toContain("inline_msg_secret");
    expect(serialized).toContain("138****8888");
    expect(serialized).toContain(REDACTED_VALUE);
  });

  it("redacts Session Cookies and AUTH_SECRET in structured logs and error messages", () => {
    const sink = createMemoryLogStream();
    const log = createLogger({ level: "info", destination: sink.stream });
    log.error(
      {
        AUTH_SECRET: "auth-secret-fixture",
        req: { headers: { cookie: "sid=dev-cookie-fixture", "x-request-id": "req-auth" } },
        res: { headers: { "set-cookie": ["__Host-sid=secure-cookie-fixture; Secure; HttpOnly"] } },
        err: new Error(
          "Session validation failed for sid=inline-cookie-fixture __Host-sid=inline-host-fixture",
        ),
      },
      "Session validation failed",
    );

    const [record] = sink.readRecords();
    expect(record).toMatchObject({
      AUTH_SECRET: REDACTED_VALUE,
      req: { headers: { cookie: REDACTED_VALUE, "x-request-id": "req-auth" } },
      res: { headers: { "set-cookie": REDACTED_VALUE } },
    });
    const serialized = JSON.stringify(record);
    expect(serialized).not.toContain("-fixture");
    expect(serialized).toContain(`sid=${REDACTED_VALUE} __Host-sid=${REDACTED_VALUE}`);
  });

  it("injects traceId/spanId into logs and tags slow PostgreSQL spans through initTelemetry", async () => {
    const exporter = new InMemorySpanExporter();
    const handle = initTelemetry({
      serviceName: "trace-unit-test",
      spanExporter: exporter,
      slowSqlThresholdMs: 25,
      registerEsmHook: false,
    });
    const sink = createMemoryLogStream();
    const log = createLogger({
      level: "info",
      serviceName: "trace-test",
      destination: sink.stream,
    });

    let expectedTraceId = "";
    let expectedSpanId = "";
    let spans: ReturnType<InMemorySpanExporter["getFinishedSpans"]> = [];
    try {
      const tracer = trace.getTracer("unit-test");
      await tracer.startActiveSpan(
        "pg.slow",
        { attributes: { "db.system": "postgresql" } },
        async (span) => {
          expectedTraceId = span.spanContext().traceId;
          expectedSpanId = span.spanContext().spanId;
          log.info("inside-active-span");
          await new Promise((r) => setTimeout(r, 35));
          span.end();
        },
      );

      // Fast PG span and slow non-PG span should NOT be tagged `db.slow`
      const fastPg = tracer.startSpan("pg.fast", { attributes: { "db.system": "postgresql" } });
      fastPg.end();

      const slowRedis = tracer.startSpan("redis.slow", { attributes: { "db.system": "redis" } });
      await new Promise((r) => setTimeout(r, 35));
      slowRedis.end();

      await handle.flush();
      spans = [...exporter.getFinishedSpans()];
    } finally {
      await handle.shutdown();
    }

    const [record] = sink.readRecords();
    expect(expectedTraceId).toMatch(/^[0-9a-f]{32}$/);
    expect(expectedSpanId).toMatch(/^[0-9a-f]{16}$/);
    expect(record?.traceId).toBe(expectedTraceId);
    expect(record?.spanId).toBe(expectedSpanId);

    const slowPgSpan = spans.find((s) => s.name === "pg.slow");
    const fastPgSpan = spans.find((s) => s.name === "pg.fast");
    const slowRedisSpan = spans.find((s) => s.name === "redis.slow");

    expect(slowPgSpan?.attributes["db.slow"]).toBe(true);
    expect(slowPgSpan?.attributes["db.slow_threshold_ms"]).toBe(25);
    expect(Number(slowPgSpan?.attributes["db.duration_ms"])).toBeGreaterThanOrEqual(25);
    expect(fastPgSpan?.attributes["db.slow"]).toBeUndefined();
    expect(slowRedisSpan?.attributes["db.slow"]).toBeUndefined();

    expect(parseOtlpHeaders("authorization=Bearer abc, x-tenant = prod")).toEqual({
      authorization: "Bearer abc",
      "x-tenant": "prod",
    });
    expect(parseOtlpHeaders("   ")).toBeUndefined();
  });

  it("returns an inert silent handle when OTEL_EXPORTER_OTLP_ENDPOINT and spanExporter are unset", async () => {
    const handle = initTelemetry({
      serviceName: "api-inert-test",
      otlpEndpoint: "",
    });
    expect(handle.enabled).toBe(false);
    await expect(handle.flush()).resolves.toBeUndefined();
    await expect(handle.shutdown()).resolves.toBeUndefined();
  });

  it("keeps ESM preload entrypoints free of static HTTP, DB, Auth, and Redis imports", () => {
    const indexPath = resolve(import.meta.dirname, "../index.ts");
    const workerPath = resolve(import.meta.dirname, "../worker.ts");
    expect(existsSync(indexPath)).toBe(true);
    expect(existsSync(workerPath)).toBe(true);

    const forbiddenStaticImport =
      /^\s*import\s+(?:type\s+)?[\s\S]*?from\s+["'](?:\.\/env|\.\/app|@workspace\/db|@workspace\/auth\/server|ioredis|@hono\/node-server)["']/m;

    for (const filePath of [indexPath, workerPath]) {
      const source = readFileSync(filePath, "utf8");
      expect(source, `Static forbidden import in ${filePath}`).not.toMatch(forbiddenStaticImport);
    }
  });
});
