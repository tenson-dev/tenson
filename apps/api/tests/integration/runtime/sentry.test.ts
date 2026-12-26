import { Writable } from "node:stream";

import { context, trace } from "@opentelemetry/api";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { afterEach, describe, expect, it } from "vitest";

import { DomainError } from "../../../src/lib/errors";
import {
  closeApiSentry,
  createLogger,
  initApiSentry,
  initTelemetry,
} from "../../../src/lib/infra/observability";
import { type ApiTestHarness, createApiTestHarness } from "../../support/harness";
import { createInMemorySentryTransport } from "../../support/sentry-transport";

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

describe("Spec 09-02 — Backend Sentry adapter, ALS correlation & app.onError", () => {
  afterEach(async () => {
    await closeApiSentry();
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

    let harness: ApiTestHarness | undefined;
    try {
      harness = await createApiTestHarness({ seed: true, logger: createSilentTestLogger() });
      const { app, protect, seeded } = harness;
      const target = await harness.createUser({
        username: "tester",
        name: "Test User",
        email: "tester@example.com",
        deptId: seeded!.rootDepartment.id,
        password: "Target123!",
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
        throw DomainError.forbidden("errors.departmentOutsideDataScope");
      });
      app.use("/api/test-sentry/protected-500", ...protect());
      app.get("/api/test-sentry/protected-500", () => {
        throw new Error("Unexpected crash with token=leaked_secret_token");
      });

      const operator = await harness.signIn(seeded!.superAdminUsername, "Admin123!");
      const switched = await operator.json(`/api/users/${target.id}/impersonate`, "POST");
      expect(switched.status).toBe(200);
      operator.applyResponse(switched);
      const rawSession = operator.jar.get("sid")!;
      expect(rawSession).toBeTruthy();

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
        const res = await operator.request("/api/test-sentry/protected-500", {
          headers: {
            authorization: "Bearer header-secret-should-strip",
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
      expect(captured?.tags?.userId).toBe(target.id);
      expect(captured?.tags?.impersonatedBy).toBe(seeded!.superAdminUserId);
      expect(captured?.tags?.release).toBe("rel-sha-999");
      expect(captured?.tags?.traceId).toBe(span.spanContext().traceId);
      expect(captured?.tags?.spanId).toMatch(/^[0-9a-f]{16}$/);
      expect(captured?.tags?.scope).toBe("http:onError");
      expect(captured?.user?.id).toBe(target.id);

      const serialized = JSON.stringify(captured);
      expect(serialized).not.toContain("leaked_secret_token");
      expect(serialized).not.toContain("header-secret-should-strip");
      expect(serialized).not.toContain(rawSession);
    } finally {
      await harness?.dispose();
      await telemetry.shutdown();
    }
  });
});
