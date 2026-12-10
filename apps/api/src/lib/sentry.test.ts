import { Writable } from "node:stream";

import { context, trace } from "@opentelemetry/api";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import * as Sentry from "@sentry/node";
import type { ErrorEvent, NodeOptions } from "@sentry/node";
import { AuthorizationGuardError, type Database, type DbPool } from "@workspace/db";
import type { Redis } from "ioredis";
import { afterEach, describe, expect, it } from "vitest";

import { createAppWithRuntime } from "../app";
import type { AuthzService } from "../modules/authz/service";
import type { ConfigRuntimeReader } from "../modules/configs/service";
import type { RealtimeEventHub } from "../modules/events/hub";
import type { ExportsModule } from "../modules/exports";
import type { JobsModule } from "../modules/jobs";
import type { AuthInstance } from "../modules/sessions/engine";
import { createQueueRegistry } from "./bullmq";
import { DomainError } from "./errors";
import {
  captureApiException,
  closeApiSentry,
  createLogger,
  initApiSentry,
  initTelemetry,
  isApiSentryEnabled,
  runWithRequestLogContext,
} from "./observability";

function createInMemorySentryTransport() {
  const events: ErrorEvent[] = [];

  const transport: NonNullable<NodeOptions["transport"]> = (options) =>
    Sentry.createTransport(options, async (request) => {
      const text =
        typeof request.body === "string"
          ? request.body
          : Buffer.from(request.body).toString("utf8");

      for (const line of text.split("\n").filter(Boolean)) {
        try {
          const parsed = JSON.parse(line) as { type?: string } & ErrorEvent;
          if (parsed && ("exception" in parsed || "message" in parsed) && !("type" in parsed)) {
            events.push(parsed);
          }
        } catch {
          // Ignore non-JSON envelope segments.
        }
      }

      return { statusCode: 200 };
    });

  return {
    transport,
    events,
    clear() {
      events.length = 0;
    },
  };
}

function createSilentTestLogger() {
  return createLogger({
    level: "silent",
    destination: new Writable({
      write(_chunk, _enc, cb) {
        cb();
      },
    }),
  });
}

function createStubApp(options?: { impersonatedBy?: string | null; userId?: string }) {
  const userId = options?.userId ?? "user-123";
  const impersonatedBy = options?.impersonatedBy ?? null;
  const user = {
    id: userId,
    username: "tester",
    name: "Test User",
    email: "tester@example.com",
    deptId: 1,
    banned: false,
  };
  const session = { id: "sess-1", impersonatedBy };

  const mockAuth = {
    api: {
      getSession: async () => ({
        headers: new Headers(),
        response: {
          user,
          session: {
            ...session,
            token: "secret-session-token-never-leaked",
          },
        },
      }),
    },
  } as unknown as AuthInstance;

  const mockDb = {
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          where: async () => [{ user, session }],
        }),
        where: () => ({
          limit: async () => [{ banned: false }],
        }),
      }),
    }),
  } as unknown as Database;

  const mockRedis = {
    status: "ready",
    defineCommand: () => undefined,
    eval: async () => [1, 1000],
    get: async () => null,
    set: async () => "OK",
    del: async () => 1,
    quit: async () => "OK",
  } as unknown as Redis;

  const mockAuthzService = {
    getSnapshot: async () => ({
      userId,
      deptId: 1,
      deptPath: "1",
      isSuperAdmin: true,
      permissions: ["*"],
      dataScope: { scope: "ALL", deptIds: [] },
    }),
  } as unknown as AuthzService;

  const mockEventHub = {
    close: async () => {},
    drainStreams: async () => {},
  } as unknown as RealtimeEventHub;

  const mockJobsModule = {
    queueRegistry: createQueueRegistry(),
    service: {},
    close: async () => {},
  } as unknown as JobsModule;

  const mockExportsModule = {
    service: {},
    close: async () => {},
  } as unknown as ExportsModule;

  return createAppWithRuntime({
    pool: {} as DbPool,
    db: mockDb,
    redis: mockRedis,
    auth: mockAuth,
    authzService: mockAuthzService,
    eventHub: mockEventHub,
    jobsModule: mockJobsModule,
    exportsModule: mockExportsModule,
    configReader: {} as ConfigRuntimeReader,
    logger: createSilentTestLogger(),
  });
}

describe("Spec 09-02 — Backend Sentry adapter, ALS correlation & app.onError", () => {
  afterEach(async () => {
    await closeApiSentry();
  });

  it("silently no-ops when SENTRY_DSN is unset", async () => {
    const handle = initApiSentry({ dsn: undefined });

    expect(handle.enabled).toBe(false);
    expect(isApiSentryEnabled()).toBe(false);
    expect(captureApiException(new Error("should be ignored"))).toBeUndefined();
    expect(await handle.flush()).toBe(true);
    expect(await handle.close()).toBe(true);
  });

  it("automatically inherits requestId, userId, impersonatedBy, and active span into captureApiException", async () => {
    const exporter = new InMemorySpanExporter();
    const telemetry = initTelemetry({
      serviceName: "api-sentry-als-test",
      spanExporter: exporter,
      registerEsmHook: false,
    });
    const sink = createInMemorySentryTransport();
    const sentry = initApiSentry({
      dsn: "https://public@sentry.invalid/1",
      release: "rel-als-1",
      transport: sink.transport,
    });

    try {
      const tracer = trace.getTracer("als-sentry-test");
      const span = tracer.startSpan("inner-work");

      await context.with(trace.setSpan(context.active(), span), async () => {
        runWithRequestLogContext(
          { requestId: "req-als-99", userId: "user-als-7", impersonatedBy: "admin-als-1" },
          () => {
            captureApiException(new Error("Inner failure without manual context"), {
              scope: "service:inner",
            });
          },
        );
      });
      span.end();

      await sentry.flush();

      expect(sink.events).toHaveLength(1);
      const captured = sink.events[0];
      expect(captured?.tags?.requestId).toBe("req-als-99");
      expect(captured?.tags?.userId).toBe("user-als-7");
      expect(captured?.tags?.impersonatedBy).toBe("admin-als-1");
      expect(captured?.tags?.traceId).toBe(span.spanContext().traceId);
      expect(captured?.tags?.spanId).toBe(span.spanContext().spanId);
      expect(captured?.tags?.scope).toBe("service:inner");
      expect(captured?.user?.id).toBe("user-als-7");
    } finally {
      await telemetry.shutdown();
    }
  });

  it("captures 5xx errors in app.onError with requestId/userId/impersonatedBy/release/traceId and suppresses 4xx", async () => {
    const exporter = new InMemorySpanExporter();
    const telemetry = initTelemetry({
      serviceName: "api-sentry-test",
      spanExporter: exporter,
      registerEsmHook: false,
    });

    const sink = createInMemorySentryTransport();
    const sentry = initApiSentry({
      dsn: "https://public@sentry.invalid/1",
      environment: "test",
      release: "rel-sha-999",
      tracesSampleRate: 0,
      transport: sink.transport,
    });

    expect(sentry.enabled).toBe(true);

    try {
      const { app, runtime } = createStubApp({
        userId: "target-user-42",
        impersonatedBy: "super-admin-1",
      });

      app.get("/api/test-sentry/domain-400", () => {
        throw DomainError.badRequest("errors.invalidInput");
      });
      app.get("/api/test-sentry/domain-403", () => {
        throw DomainError.forbidden("errors.forbidden");
      });
      app.get("/api/test-sentry/domain-404", () => {
        throw DomainError.notFound("errors.notFound");
      });
      app.get("/api/test-sentry/authz-403", () => {
        throw new AuthorizationGuardError("FORBIDDEN", "errors.departmentOutsideDataScope");
      });
      app.use("/api/test-sentry/protected-500", ...runtime.protect());
      app.get("/api/test-sentry/protected-500", () => {
        throw new Error("Unexpected crash with token=leaked_secret_token");
      });

      for (const [path, expectedStatus] of [
        ["/api/test-sentry/domain-400", 400],
        ["/api/test-sentry/domain-403", 403],
        ["/api/test-sentry/domain-404", 404],
        ["/api/test-sentry/authz-403", 403],
      ] as const) {
        const res = await app.request(path);
        expect(res.status).toBe(expectedStatus);
      }

      await sentry.flush();
      expect(sink.events).toHaveLength(0);

      const tracer = trace.getTracer("sentry-test");
      const span = tracer.startSpan("http-500-span");
      let responseRequestId: string | null = null;

      await context.with(trace.setSpan(context.active(), span), async () => {
        const res = await app.request("/api/test-sentry/protected-500", {
          headers: {
            authorization: "Bearer header-secret-should-strip",
            cookie: "session=cookie-secret-should-strip",
          },
        });
        expect(res.status).toBe(500);
        responseRequestId = res.headers.get("x-request-id");
      });
      span.end();

      await sentry.flush();

      expect(sink.events).toHaveLength(1);
      const captured = sink.events[0];
      expect(captured?.tags?.requestId).toBe(responseRequestId);
      expect(captured?.tags?.userId).toBe("target-user-42");
      expect(captured?.tags?.impersonatedBy).toBe("super-admin-1");
      expect(captured?.tags?.release).toBe("rel-sha-999");
      expect(captured?.tags?.traceId).toBe(span.spanContext().traceId);
      expect(captured?.tags?.spanId).toMatch(/^[0-9a-f]{16}$/);
      expect(captured?.tags?.scope).toBe("http:onError");
      expect(captured?.user?.id).toBe("target-user-42");

      const serialized = JSON.stringify(captured);
      expect(serialized).not.toContain("leaked_secret_token");
      expect(serialized).not.toContain("header-secret-should-strip");
      expect(serialized).not.toContain("cookie-secret-should-strip");
      expect(serialized).not.toContain("secret-session-token-never-leaked");
    } finally {
      await telemetry.shutdown();
    }
  });
});
