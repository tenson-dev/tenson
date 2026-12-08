import { register } from "node:module";

import type { Context } from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { IORedisInstrumentation } from "@opentelemetry/instrumentation-ioredis";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import {
  BatchSpanProcessor,
  type ReadableSpan,
  SimpleSpanProcessor,
  type Span,
  type SpanExporter,
  type SpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";

export interface TelemetryOptions {
  readonly serviceName?: string;
  readonly otlpEndpoint?: string;
  readonly otlpHeaders?: string;
  readonly slowSqlThresholdMs?: number;
  /** Test seam allowing in-memory SpanExporter injection without network calls. */
  readonly spanExporter?: SpanExporter;
  /** Override ESM hook registration (defaults to `true` when telemetry is enabled). */
  readonly registerEsmHook?: boolean;
}

export interface TelemetryHandle {
  readonly enabled: boolean;
  readonly flush: () => Promise<void>;
  readonly shutdown: () => Promise<void>;
}

const DEFAULT_SLOW_SQL_THRESHOLD_MS = 500;

let esmHookRegistered = false;
let activeTelemetryHandle: TelemetryHandle | null = null;

export async function flushActiveTelemetry(): Promise<void> {
  if (!activeTelemetryHandle) return;
  await activeTelemetryHandle.flush();
}

export async function shutdownActiveTelemetry(): Promise<void> {
  const handle = activeTelemetryHandle;
  if (!handle) return;
  activeTelemetryHandle = null;
  await handle.shutdown();
}

export function parseOtlpHeaders(raw?: string): Record<string, string> | undefined {
  if (!raw?.trim()) {
    return undefined;
  }
  const headers: Record<string, string> = {};
  for (const entry of raw.split(",")) {
    const eqIndex = entry.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = entry.slice(0, eqIndex).trim();
    const value = entry.slice(eqIndex + 1).trim();
    if (key && value) {
      headers[key] = value;
    }
  }
  return Object.keys(headers).length > 0 ? headers : undefined;
}

function resolveOtlpTracesUrl(endpoint: string): string {
  const trimmed = endpoint.trim().replace(/\/+$/, "");
  return trimmed.endsWith("/v1/traces") ? trimmed : `${trimmed}/v1/traces`;
}

/**
 * Enriches PostgreSQL spans exceeding `slowSqlThresholdMs` with `db.slow=true`,
 * `db.slow_threshold_ms`, and `db.duration_ms` BEFORE the export SpanProcessor serializes them.
 */
export class SlowSqlSpanProcessor implements SpanProcessor {
  readonly slowSqlThresholdMs: number;

  constructor(slowSqlThresholdMs = DEFAULT_SLOW_SQL_THRESHOLD_MS) {
    this.slowSqlThresholdMs =
      Number.isFinite(slowSqlThresholdMs) && slowSqlThresholdMs > 0
        ? slowSqlThresholdMs
        : DEFAULT_SLOW_SQL_THRESHOLD_MS;
  }

  onStart(_span: Span, _parentContext: Context): void {}

  onEnd(span: ReadableSpan): void {
    const dbSystem = span.attributes["db.system"] ?? span.attributes["db.system.name"];
    if (dbSystem !== "postgresql") {
      return;
    }

    const durationMs = span.duration[0] * 1000 + span.duration[1] / 1_000_000;
    if (durationMs >= this.slowSqlThresholdMs) {
      const attributes = span.attributes as Record<string, unknown>;
      attributes["db.slow"] = true;
      attributes["db.slow_threshold_ms"] = this.slowSqlThresholdMs;
      attributes["db.duration_ms"] = Math.round(durationMs * 100) / 100;
    }
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

export function initTelemetry(options: TelemetryOptions = {}): TelemetryHandle {
  const otlpEndpoint = options.otlpEndpoint?.trim();
  const hasTestExporter = options.spanExporter !== undefined;

  if (!otlpEndpoint && !hasTestExporter) {
    return {
      enabled: false,
      flush: async () => {},
      shutdown: async () => {},
    };
  }

  if (options.registerEsmHook !== false && !esmHookRegistered) {
    register("@opentelemetry/instrumentation/hook.mjs", import.meta.url);
    esmHookRegistered = true;
  }

  const serviceName = options.serviceName?.trim() || "tanstack-admin-api";
  const slowSqlThresholdMs = options.slowSqlThresholdMs ?? DEFAULT_SLOW_SQL_THRESHOLD_MS;

  const exporter: SpanExporter = options.spanExporter
    ? options.spanExporter
    : new OTLPTraceExporter({
        url: resolveOtlpTracesUrl(otlpEndpoint ?? ""),
        headers: parseOtlpHeaders(options.otlpHeaders),
      });

  const exportProcessor = options.spanExporter
    ? new SimpleSpanProcessor(exporter)
    : new BatchSpanProcessor(exporter);

  const slowSqlProcessor = new SlowSqlSpanProcessor(slowSqlThresholdMs);

  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: serviceName,
    }),
    spanProcessors: [slowSqlProcessor, exportProcessor],
    metricReaders: [],
    logRecordProcessors: [],
    instrumentations: [
      new HttpInstrumentation(),
      new PgInstrumentation({
        enhancedDatabaseReporting: false,
      }),
      new IORedisInstrumentation(),
    ],
  });

  sdk.start();

  const handle: TelemetryHandle = {
    enabled: true,
    async flush() {
      await exportProcessor.forceFlush();
    },
    async shutdown() {
      if (activeTelemetryHandle === handle) {
        activeTelemetryHandle = null;
      }
      await sdk.shutdown();
    },
  };
  activeTelemetryHandle = handle;

  return handle;
}
