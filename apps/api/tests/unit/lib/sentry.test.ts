import { context, trace } from "@opentelemetry/api";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { afterEach, describe, expect, it } from "vitest";

import {
  captureApiException,
  closeApiSentry,
  initApiSentry,
  initTelemetry,
  isApiSentryEnabled,
  runWithRequestLogContext,
} from "../../../src/lib/infra/observability";
import { createInMemorySentryTransport } from "../../support/sentry-transport";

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
});
