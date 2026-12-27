import { randomUUID } from "node:crypto";
import { register } from "node:module";

import type { Context } from "@opentelemetry/api";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { OTLPTraceExporter as ProtobufTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { IORedisInstrumentation } from "@opentelemetry/instrumentation-ioredis";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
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
import type { Observers } from "@tenson/agent/server";

import { DEFAULT_SLOW_SQL_THRESHOLD_MS } from "./config";

export interface TelemetryOptions {
  readonly observers?: Observers;
  /**
   * When true, registers a hot-reloadable agent span processor even if no static
   * observers are set at boot so runtime DB configuration can activate collectors
   * without restarting the process.
   */
  readonly enableAgentObservers?: boolean;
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

let esmHookRegistered = false;
let activeTelemetryHandle: TelemetryHandle | null = null;
let activeAgentSpanProcessor: DynamicAgentSpanProcessor | null = null;

function buildAgentObserverProcessors(observers: Observers | undefined): BatchSpanProcessor[] {
  const { phoenix, langfuse } = observers ?? {};
  const result: BatchSpanProcessor[] = [];
  for (const [target, path] of [
    [phoenix, "/v1/traces"],
    [langfuse, "/api/public/otel/v1/traces"],
  ] as const) {
    if (!target) continue;
    // Phoenix requires binary OTLP over HTTP; keep the existing API exporter on JSON.
    result.push(
      new BatchSpanProcessor(
        new ProtobufTraceExporter({
          url: target.url + path,
          headers: target.authorization ? { Authorization: target.authorization } : {},
        }),
        { scheduledDelayMillis: 500 },
      ),
    );
  }
  return result;
}

/**
 * Hot-reloadable SpanProcessor for `@tenson/agent` OpenInference spans.
 * Atomically swaps underlying OTLP batch processors when Admin observability
 * configuration changes, flushing and shutting down the previous exporters.
 */
export class DynamicAgentSpanProcessor implements SpanProcessor {
  private processors: BatchSpanProcessor[];

  constructor(observers?: Observers) {
    this.processors = buildAgentObserverProcessors(observers);
  }

  onStart(_span: Span, _parentContext: Context): void {}

  onEnd(span: ReadableSpan): void {
    if (
      span.instrumentationScope.name !== "@tenson/agent" ||
      !span.attributes["openinference.span.kind"]
    ) {
      return;
    }
    for (const processor of this.processors) {
      processor.onEnd(span);
    }
  }

  async reload(observers: Observers): Promise<void> {
    const next = buildAgentObserverProcessors(observers);
    const previous = this.processors;
    this.processors = next;
    await Promise.allSettled(previous.map((processor) => processor.shutdown()));
  }

  async forceFlush(): Promise<void> {
    await Promise.all(this.processors.map((processor) => processor.forceFlush()));
  }

  async shutdown(): Promise<void> {
    const previous = this.processors;
    this.processors = [];
    await Promise.all(previous.map((processor) => processor.shutdown()));
  }
}

export async function reloadAgentTelemetryObservers(observers: Observers): Promise<void> {
  await activeAgentSpanProcessor?.reload(observers);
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

export function createOtlpMetricReader(endpoint?: string, headers?: string) {
  if (!endpoint?.trim()) return;
  const base = endpoint
    .trim()
    .replace(/\/+$/u, "")
    .replace(/\/v1\/traces$/u, "");
  return new PeriodicExportingMetricReader({
    exporter: new OTLPMetricExporter({
      url: `${base}/v1/metrics`,
      headers: parseOtlpHeaders(headers),
    }),
  });
}

/**
 * Enriches PostgreSQL spans exceeding `slowSqlThresholdMs` with `db.slow=true`,
 * `db.slow_threshold_ms`, and `db.duration_ms` BEFORE the export SpanProcessor serializes them.
 */
class SlowSqlSpanProcessor implements SpanProcessor {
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
  const { phoenix, langfuse } = options.observers ?? {};
  const hasAgentObservers = Boolean(phoenix || langfuse || options.enableAgentObservers);
  if (!otlpEndpoint && !options.spanExporter && !hasAgentObservers) {
    return {
      enabled: false,
      flush: async () => {},
      shutdown: async () => {},
    };
  }

  if (options.registerEsmHook !== false && !esmHookRegistered) {
    // oxlint-disable-next-line typescript/no-deprecated -- @opentelemetry/instrumentation/hook.mjs is an async ESM loader hook
    register("@opentelemetry/instrumentation/hook.mjs", import.meta.url);
    esmHookRegistered = true;
  }

  const serviceName = options.serviceName?.trim() || "tenson-api";
  const slowSqlThresholdMs = options.slowSqlThresholdMs ?? DEFAULT_SLOW_SQL_THRESHOLD_MS;

  const processors: SpanProcessor[] = [];
  if (options.spanExporter) processors.push(new SimpleSpanProcessor(options.spanExporter));
  else if (otlpEndpoint)
    processors.push(
      new BatchSpanProcessor(
        new OTLPTraceExporter({
          url: resolveOtlpTracesUrl(otlpEndpoint),
          headers: parseOtlpHeaders(options.otlpHeaders),
        }),
      ),
    );
  const agentProcessor = hasAgentObservers
    ? new DynamicAgentSpanProcessor(options.observers)
    : null;
  if (agentProcessor) {
    processors.push(agentProcessor);
    activeAgentSpanProcessor = agentProcessor;
  }

  const slowSqlProcessor = new SlowSqlSpanProcessor(slowSqlThresholdMs);

  const metricReader = createOtlpMetricReader(otlpEndpoint, options.otlpHeaders);
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: serviceName,
      "service.instance.id": randomUUID(),
    }),
    spanProcessors: [slowSqlProcessor, ...processors],
    metricReaders: metricReader ? [metricReader] : [],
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
      await Promise.all(processors.map((processor) => processor.forceFlush()));
    },
    async shutdown() {
      if (activeTelemetryHandle === handle) {
        activeTelemetryHandle = null;
      }
      if (agentProcessor && activeAgentSpanProcessor === agentProcessor) {
        activeAgentSpanProcessor = null;
      }
      await sdk.shutdown();
    },
  };
  activeTelemetryHandle = handle;

  return handle;
}

export async function shutdownTelemetry(): Promise<void> {
  const handle = activeTelemetryHandle;
  activeTelemetryHandle = null;
  await handle?.shutdown();
}
