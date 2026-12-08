import { Writable } from "node:stream";

import { context, trace } from "@opentelemetry/api";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import * as Sentry from "@sentry/node";
import type { ErrorEvent, NodeOptions } from "@sentry/node";
import type { AuthInstance } from "@workspace/auth/server";
import { AuthorizationGuardError, type Database, type DbPool } from "@workspace/db";
import { REDACTED_VALUE } from "@workspace/shared";
import type { Redis } from "ioredis";
import { afterEach, describe, expect, it } from "vitest";

import { createAppWithRuntime } from "../app";
import type { AuthzService } from "../modules/authz/service";
import type { ConfigRuntimeReader } from "../modules/configs/service";
import type { RealtimeEventHub } from "../modules/events/hub";
import type { ExportsModule } from "../modules/exports";
import type { JobsModule } from "../modules/jobs";
import { createQueueRegistry } from "./bullmq";
import { DomainError } from "./errors";
import { createLogger } from "./logger";
import {
  captureApiException,
  closeApiSentry,
  initApiSentry,
  isApiSentryEnabled,
  sanitizeApiSentryEvent,
} from "./sentry";
import { initTelemetry } from "./telemetry";

function createInMemorySentryTransport() {
  const events: ErrorEvent[] = [];

  const transport: NonNullable<NodeOptions["transport"]> = (options) =>
    Sentry.createTransport(options, async (request) => {
      const text =
        typeof request.body === "string"
          ? request.body
          : Buffer.from(request.body).toString("utf8");
      const lines = text.split("\n").filter(Boolean);

      for (let i = 0; i < lines.length; i += 1) {
        try {
          const parsed = JSON.parse(lines[i] ?? "") as { type?: string } & ErrorEvent;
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

  const mockAuth = {
    handler: async () => new Response(null, { status: 404 }),
    api: {
      getSession: async () => ({
        headers: new Headers(),
        response: {
          user: {
            id: userId,
            username: "tester",
            name: "Test User",
            email: "tester@example.com",
            deptId: 1,
            banned: false,
          },
          session: {
            id: "sess-1",
            token: "secret-session-token-never-leaked",
            impersonatedBy,
          },
        },
      }),
    },
  } as unknown as AuthInstance;

  const mockDb = {
    select: () => ({
      from: () => ({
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

describe("Spec 09-02 — Backend Sentry SDK integration & redaction", () => {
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

  it("strips authorization/cookie/set-cookie headers and redacts sensitive fields in beforeSend", () => {
    const rawEvent: ErrorEvent = {
      type: undefined,
      message:
        "Failed with Bearer secret-bearer-token and postgres://admin:dbpass@localhost:5432/app",
      exception: {
        values: [
          {
            type: "Error",
            value: "Login failed password=MySecretPassword123",
          },
        ],
      },
      request: {
        url: "https://example.com/api/login?token=abc123",
        query_string: "token=abc123&page=1",
        headers: {
          authorization: "Bearer secret-jwt",
          cookie: "better-auth.session_token=secret",
          "set-cookie": "sid=secret",
          "x-api-key": "top-secret-key",
          "x-request-id": "req-123",
        },
        cookies: { session: "secret" },
        data: {
          username: "admin",
          password: "AdminPassword!",
          nested: {
            refreshToken: "rt-123456",
            phone: "13812345678",
          },
        },
      },
      extra: {
        smtpPassword: "smtp-secret-password",
        safeField: "ok",
      },
      contexts: {
        custom: {
          apiKey: "secret-api-key",
          region: "cn-east",
        },
      },
    };
    const sanitized = sanitizeApiSentryEvent(rawEvent);

    expect(sanitized.message).not.toContain("secret-bearer-token");
    expect(sanitized.message).not.toContain("dbpass");
    expect(sanitized.message).toContain(REDACTED_VALUE);

    expect(sanitized.exception?.values?.[0]?.value).not.toContain("MySecretPassword123");
    expect(sanitized.exception?.values?.[0]?.value).toContain(REDACTED_VALUE);

    expect(sanitized.request?.headers?.authorization).toBeUndefined();
    expect(sanitized.request?.headers?.cookie).toBeUndefined();
    expect(sanitized.request?.headers?.["set-cookie"]).toBeUndefined();
    expect(sanitized.request?.headers?.["x-api-key"]).toBeUndefined();
    expect(sanitized.request?.headers?.["x-request-id"]).toBe("req-123");
    expect(sanitized.request?.cookies).toBeUndefined();
    expect(JSON.stringify(sanitized.request?.query_string)).not.toContain("abc123");
    expect(JSON.stringify(sanitized.request?.query_string)).toContain("page=1");
    expect(sanitized.request?.url).not.toContain("abc123");

    expect(JSON.stringify(sanitized.request?.data)).not.toContain("AdminPassword!");
    expect(JSON.stringify(sanitized.request?.data)).not.toContain("rt-123456");
    expect(JSON.stringify(sanitized.request?.data)).not.toContain("13812345678");
    expect(sanitized.extra?.smtpPassword).toBe(REDACTED_VALUE);
    expect(sanitized.extra?.safeField).toBe("ok");
    expect((sanitized.contexts?.custom as Record<string, unknown>)?.apiKey).toBe(REDACTED_VALUE);
    expect((sanitized.contexts?.custom as Record<string, unknown>)?.region).toBe("cn-east");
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
        throw DomainError.badRequest("Invalid parameter");
      });
      app.get("/api/test-sentry/domain-403", () => {
        throw DomainError.forbidden("Forbidden");
      });
      app.get("/api/test-sentry/domain-404", () => {
        throw DomainError.notFound("Not found");
      });
      app.get("/api/test-sentry/authz-403", () => {
        throw new AuthorizationGuardError("FORBIDDEN", "Dept out of scope");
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
