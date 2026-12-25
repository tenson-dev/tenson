import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { register } from "node:module";
import { dirname, resolve } from "node:path";

import { type Context, isSpanContextValid, trace } from "@opentelemetry/api";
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
import * as Sentry from "@sentry/node";
import type { ErrorEvent, NodeOptions } from "@sentry/node";
import type { Observers } from "@tenson/agent/server";
import type { SlowQueryEvent } from "@tenson/db";
import {
  createSentryClient,
  REDACTED_VALUE,
  redactSensitiveData,
  redactSensitiveText,
  type SentryClientHandle,
} from "@tenson/shared";
import { PINO_REDACT_PATHS } from "@tenson/shared/log-redaction";
import pino, { type DestinationStream, type Logger, type LoggerOptions } from "pino";
import { z } from "zod";

export type LogLevel = "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";

export interface RequestLogContext {
  requestId: string;
  userId?: string | null;
  impersonatedBy?: string | null;
}

export interface ActiveCorrelationContext {
  readonly requestId?: string;
  readonly userId?: string | null;
  readonly impersonatedBy?: string | null;
  readonly traceId?: string;
  readonly spanId?: string;
}

export interface CreateLoggerOptions {
  readonly level?: LogLevel;
  readonly serviceName?: string;
  readonly destination?: DestinationStream;
}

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

export interface ApiSentryInitOptions {
  readonly dsn?: string;
  readonly environment?: string;
  readonly release?: string;
  readonly tracesSampleRate?: number;
  /** Test seam allowing an in-memory Sentry transport without network calls. */
  readonly transport?: NodeOptions["transport"];
}

export type ApiSentryHandle = SentryClientHandle;

export interface ApiSentryCaptureContext {
  readonly requestId?: string | null;
  readonly userId?: string | null;
  readonly impersonatedBy?: string | null;
  readonly traceId?: string | null;
  readonly spanId?: string | null;
  readonly release?: string | null;
  readonly scope?: string | null;
  readonly method?: string | null;
  readonly path?: string | null;
  readonly tags?: Record<string, string | number | boolean | null | undefined>;
  readonly extra?: Record<string, unknown>;
}

const DEFAULT_SLOW_SQL_THRESHOLD_MS = 500;
const VALID_LOG_LEVELS = new Set<LogLevel>([
  "fatal",
  "error",
  "warn",
  "info",
  "debug",
  "trace",
  "silent",
]);

function emptyStringToUndefined(value: unknown): unknown {
  return typeof value === "string" && value.trim() === "" ? undefined : value;
}

/**
 * Single source of truth for API & Worker observability and graceful-shutdown env fields.
 * Shared between pre-boot telemetry/Sentry initialization and full `apps/api/src/env.ts` schemas.
 */
export const observabilityEnvFields = {
  LOG_LEVEL: z.preprocess(
    emptyStringToUndefined,
    z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  ),
  OTEL_SERVICE_NAME: z.preprocess(
    emptyStringToUndefined,
    z.string().trim().min(1).default("tenson-api"),
  ),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.preprocess(emptyStringToUndefined, z.url().optional()),
  OTEL_EXPORTER_OTLP_HEADERS: z.string().trim().optional().default(""),
  SLOW_SQL_THRESHOLD_MS: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(1).default(DEFAULT_SLOW_SQL_THRESHOLD_MS),
  ),
  SENTRY_DSN: z.preprocess(emptyStringToUndefined, z.url().optional()),
  SENTRY_ENVIRONMENT: z.preprocess(emptyStringToUndefined, z.string().trim().optional()),
  SENTRY_RELEASE: z.preprocess(emptyStringToUndefined, z.string().trim().optional()),
  SENTRY_TRACES_SAMPLE_RATE: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().min(0).max(1).default(0),
  ),
  SHUTDOWN_DRAIN_DELAY_MS: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(0).max(60_000).default(0),
  ),
  SHUTDOWN_TIMEOUT_MS: z.preprocess(
    emptyStringToUndefined,
    z.coerce.number().int().min(1_000).max(300_000).default(30_000),
  ),
};

const observabilityEnvSchema = z.object(observabilityEnvFields);

const collectorUrlSchema = z.preprocess(
  emptyStringToUndefined,
  z
    .url({ protocol: /^https?$/ })
    .refine((value) => {
      const url = URL.parse(value);
      return url && url.href === url.origin + url.pathname;
    }, "Expected an HTTP(S) URL without credentials, query or fragment")
    .optional(),
);

export const agentObserverEnvFields = {
  PHOENIX_COLLECTOR_ENDPOINT: collectorUrlSchema,
  PHOENIX_API_KEY: z.preprocess(emptyStringToUndefined, z.string().trim().optional()),
  LANGFUSE_PUBLIC_KEY: z.preprocess(emptyStringToUndefined, z.string().trim().optional()),
  LANGFUSE_SECRET_KEY: z.preprocess(emptyStringToUndefined, z.string().trim().optional()),
  LANGFUSE_BASE_URL: collectorUrlSchema,
};
const agentObserverEnvSchema = z.object(agentObserverEnvFields);

export function agentObservers(env: z.output<typeof agentObserverEnvSchema>): Observers {
  const observers: Observers = {};
  if (env.PHOENIX_COLLECTOR_ENDPOINT)
    observers.phoenix = {
      url: env.PHOENIX_COLLECTOR_ENDPOINT.replace(/\/+$/, "").replace(/\/v1\/traces$/, ""),
      authorization: env.PHOENIX_API_KEY && `Bearer ${env.PHOENIX_API_KEY}`,
    };
  if (env.LANGFUSE_PUBLIC_KEY && env.LANGFUSE_SECRET_KEY && env.LANGFUSE_BASE_URL) {
    const credentials = Buffer.from(
      `${env.LANGFUSE_PUBLIC_KEY}:${env.LANGFUSE_SECRET_KEY}`,
    ).toString("base64");
    observers.langfuse = {
      url: env.LANGFUSE_BASE_URL.replace(/\/+$/, ""),
      authorization: `Basic ${credentials}`,
    };
  }
  return observers;
}

// ---------------------------------------------------------------------------
// Workspace `.env` discovery (pre-boot safe: imports only `node:fs` & `node:path`)
// ---------------------------------------------------------------------------

/**
 * Walks upward from the given starting directories (compiled `dist/` or `src/` and `process.cwd()`)
 * to locate the nearest workspace `.env` file, stopping at `pnpm-workspace.yaml` or filesystem root.
 */
export function findWorkspaceEnvFile(
  startDirs: readonly string[] = [import.meta.dirname, process.cwd()],
): string | null {
  const visited = new Set<string>();

  for (const startDir of startDirs) {
    if (!startDir) continue;
    let current = resolve(startDir);

    while (!visited.has(current)) {
      visited.add(current);

      const candidate = resolve(current, ".env");
      if (existsSync(candidate)) {
        return candidate;
      }

      if (existsSync(resolve(current, "pnpm-workspace.yaml"))) {
        break;
      }

      const parent = dirname(current);
      if (parent === current) {
        break;
      }
      current = parent;
    }
  }

  return null;
}

/**
 * Loads the nearest workspace `.env` file into `process.env` when present without overwriting
 * variables already supplied by the container or shell environment.
 */
export function loadWorkspaceEnvFile(startDirs?: readonly string[]): string | null {
  const envPath = findWorkspaceEnvFile(startDirs);
  if (envPath) {
    process.loadEnvFile(envPath);
  }
  return envPath;
}

// ---------------------------------------------------------------------------
// Request & Trace Correlation Context (shared across Pino & Sentry)
// ---------------------------------------------------------------------------

const requestLogContextStorage = new AsyncLocalStorage<RequestLogContext>();

export function runWithRequestLogContext<T>(ctx: RequestLogContext, fn: () => T): T {
  return requestLogContextStorage.run({ ...ctx }, fn);
}

export function getRequestLogContext(): RequestLogContext | undefined {
  return requestLogContextStorage.getStore();
}

export function setRequestLogActor(actor: {
  userId?: string | null;
  impersonatedBy?: string | null;
}): void {
  const store = requestLogContextStorage.getStore();
  if (!store) return;
  if (actor.userId !== undefined) {
    store.userId = actor.userId;
  }
  if (actor.impersonatedBy !== undefined) {
    store.impersonatedBy = actor.impersonatedBy;
  }
}

export function getActiveCorrelationContext(): ActiveCorrelationContext {
  const ctx = requestLogContextStorage.getStore();
  const spanContext = trace.getActiveSpan()?.spanContext();
  const hasValidSpan = Boolean(spanContext && isSpanContextValid(spanContext));

  return {
    ...(ctx
      ? {
          requestId: ctx.requestId,
          userId: ctx.userId ?? null,
          impersonatedBy: ctx.impersonatedBy ?? null,
        }
      : {}),
    ...(hasValidSpan && spanContext
      ? {
          traceId: spanContext.traceId,
          spanId: spanContext.spanId,
        }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// Structured Pino Logger & Slow-SQL Hook
// ---------------------------------------------------------------------------

export function resolveDefaultLogLevel(raw = process.env.LOG_LEVEL): LogLevel {
  const normalized = raw?.trim().toLowerCase();
  if (normalized && VALID_LOG_LEVELS.has(normalized as LogLevel)) {
    return normalized as LogLevel;
  }
  return "info";
}

function sanitizeErrorRecord(error: Error): Record<string, unknown> {
  const ownProps = Object.fromEntries(Object.entries(error));
  const redactedOwnProps =
    Object.keys(ownProps).length > 0
      ? (redactSensitiveData(ownProps) as Record<string, unknown>)
      : {};

  return {
    ...redactedOwnProps,
    type: error.name,
    message: redactSensitiveText(error.message),
    ...(error.stack ? { stack: redactSensitiveText(error.stack) } : {}),
  };
}

function sanitizeNestedErrors(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (value instanceof Date) {
    return value;
  }
  if (value instanceof Error) {
    return sanitizeErrorRecord(value);
  }
  if (seen.has(value)) {
    return "[CIRCULAR]";
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeNestedErrors(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry === undefined) continue;
    out[key] = sanitizeNestedErrors(entry, seen);
  }
  return out;
}

function sanitizeLogValue(value: unknown): unknown {
  if (value instanceof Error) {
    return sanitizeErrorRecord(value);
  }
  if (typeof value === "string") {
    return redactSensitiveText(value);
  }
  if (value !== null && typeof value === "object") {
    return redactSensitiveData(sanitizeNestedErrors(value));
  }
  return value;
}

function sanitizeLogObject(obj: Record<string, unknown>): Record<string, unknown> {
  const sanitized = sanitizeLogValue(obj);
  if (sanitized !== null && typeof sanitized === "object" && !Array.isArray(sanitized)) {
    const record = sanitized as Record<string, unknown>;
    if (typeof record.message === "string") {
      record.message = redactSensitiveText(record.message);
    }
    if (typeof record.stack === "string") {
      record.stack = redactSensitiveText(record.stack);
    }
    if (record.err && typeof record.err === "object" && !Array.isArray(record.err)) {
      const errRecord = record.err as Record<string, unknown>;
      if (typeof errRecord.message === "string") {
        errRecord.message = redactSensitiveText(errRecord.message);
      }
      if (typeof errRecord.stack === "string") {
        errRecord.stack = redactSensitiveText(errRecord.stack);
      }
    }
    return record;
  }
  return obj;
}

export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const serviceName =
    options.serviceName ?? (process.env.OTEL_SERVICE_NAME?.trim() || "tenson-api");

  const pinoOptions: LoggerOptions = {
    level: options.level ?? resolveDefaultLogLevel(),
    base: { service: serviceName },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: [
        ...PINO_REDACT_PATHS,
        ...["PHOENIX_API_KEY", "LANGFUSE_SECRET_KEY"].flatMap((key) => [
          key,
          `*.${key}`,
          `*.*.${key}`,
        ]),
      ],
      censor: REDACTED_VALUE,
    },
    mixin() {
      const correlation = getActiveCorrelationContext();
      const fields: Record<string, unknown> = {};
      if (correlation.requestId !== undefined) {
        fields.requestId = correlation.requestId;
        fields.userId = correlation.userId ?? null;
        fields.impersonatedBy = correlation.impersonatedBy ?? null;
      }
      if (correlation.traceId) {
        fields.traceId = correlation.traceId;
      }
      if (correlation.spanId) {
        fields.spanId = correlation.spanId;
      }
      return fields;
    },
    serializers: {
      err: (err: unknown) =>
        err instanceof Error ? sanitizeErrorRecord(err) : sanitizeLogValue(err),
      error: (err: unknown) =>
        err instanceof Error ? sanitizeErrorRecord(err) : sanitizeLogValue(err),
    },
    formatters: {
      level(label) {
        return { level: label };
      },
      log(object) {
        return sanitizeLogObject(object);
      },
    },
    hooks: {
      logMethod(inputArgs, method) {
        const [first, second, ...rest] = inputArgs;
        if (typeof first === "string") {
          return method.apply(this, [redactSensitiveText(first), second, ...rest] as Parameters<
            typeof method
          >);
        }
        if (first instanceof Error) {
          const msg =
            typeof second === "string"
              ? redactSensitiveText(second)
              : redactSensitiveText(first.message);
          return method.apply(this, [
            { err: sanitizeErrorRecord(first) },
            msg,
            ...rest,
          ] as Parameters<typeof method>);
        }
        if (typeof second === "string") {
          return method.apply(this, [first, redactSensitiveText(second), ...rest] as Parameters<
            typeof method
          >);
        }
        return method.apply(this, inputArgs);
      },
    },
  };

  return options.destination ? pino(pinoOptions, options.destination) : pino(pinoOptions);
}

export const logger: Logger = createLogger();

export function configureLogger(options: { level?: LogLevel; serviceName?: string }): void {
  if (options.level) {
    logger.level = options.level;
  }
  if (options.serviceName && logger.bindings().service !== options.serviceName) {
    logger.setBindings({ service: options.serviceName });
  }
}

/**
 * Builds the canonical Slow-SQL structured warning handler bound to the given Pino logger
 * (defaults to the module's structured `logger`). Shared between production backing stores
 * and integration tests so slow-SQL wiring has one single source of truth.
 */
export function createSlowQueryHandler(
  targetLogger: Logger = logger,
): (event: SlowQueryEvent) => void {
  return (event) => {
    targetLogger.warn(
      {
        slowSql: true,
        durationMs: event.durationMs,
        thresholdMs: event.thresholdMs,
        statement: redactSensitiveText(event.sql),
      },
      "Slow SQL query detected",
    );
  };
}

// ---------------------------------------------------------------------------
// OpenTelemetry Tracing & Slow-SQL Span Processor
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Sentry Node Adapter (backed by shared isomorphic `createSentryClient`)
// ---------------------------------------------------------------------------

const apiSentryClient = createSentryClient<NodeOptions, ErrorEvent>({
  init: (options) => {
    // `@sentry/node` v11 uses `enableOpenTelemetrySetup: false` so Sentry never registers a
    // competing global TracerProvider over OpenTelemetry's `NodeSDK`.
    Sentry.init({
      ...options,
      enableOpenTelemetrySetup: false,
    });
  },
  isEnabled: () => Sentry.isEnabled(),
  withScope: (fn) => Sentry.withScope((scope) => fn(scope)),
  captureException: (error) => Sentry.captureException(error),
  flush: (timeoutMs) => Sentry.flush(timeoutMs),
  close: (timeoutMs) => Sentry.close(timeoutMs),
});

export function initApiSentry(options: ApiSentryInitOptions = {}): ApiSentryHandle {
  return apiSentryClient.init({
    dsn: options.dsn,
    environment: options.environment,
    release: options.release,
    tracesSampleRate: options.tracesSampleRate,
    hasCustomTransport: options.transport !== undefined,
    extraInitOptions: options.transport ? { transport: options.transport } : undefined,
  });
}

export function isApiSentryEnabled(): boolean {
  return apiSentryClient.isEnabled();
}

/**
 * Captures an exception to Sentry, automatically enriching tags from the active
 * `RequestLogContext` (`requestId`, `userId`, `impersonatedBy`) and active OpenTelemetry span
 * (`traceId`, `spanId`) unless explicitly overridden by `captureContext`.
 */
export function captureApiException(
  error: unknown,
  captureContext?: ApiSentryCaptureContext,
): string | undefined {
  const correlation = getActiveCorrelationContext();
  const requestId = captureContext?.requestId ?? correlation.requestId;
  const userId = captureContext?.userId ?? correlation.userId;
  const impersonatedBy = captureContext?.impersonatedBy ?? correlation.impersonatedBy;
  const traceId = captureContext?.traceId ?? correlation.traceId;
  const spanId = captureContext?.spanId ?? correlation.spanId;

  return apiSentryClient.captureException(error, {
    release: captureContext?.release,
    scope: captureContext?.scope,
    userId,
    tags: {
      ...(requestId ? { requestId } : {}),
      ...(impersonatedBy ? { impersonatedBy } : {}),
      ...(traceId ? { traceId } : {}),
      ...(spanId ? { spanId } : {}),
      ...(captureContext?.method ? { method: captureContext.method } : {}),
      ...(captureContext?.path ? { path: captureContext.path } : {}),
      ...captureContext?.tags,
    },
    extra: captureContext?.extra,
  });
}

export function flushApiSentry(timeoutMs = 2_000): Promise<boolean> {
  return apiSentryClient.flush(timeoutMs);
}

export function closeApiSentry(timeoutMs = 2_000): Promise<boolean> {
  return apiSentryClient.close(timeoutMs);
}

// ---------------------------------------------------------------------------
// Unified Pre-Boot Bootstrap & Graceful Shutdown
// ---------------------------------------------------------------------------

/**
 * Shared pre-boot observability initializer for API and standalone Worker entrypoints.
 * Must execute BEFORE dynamically importing `server-main` or `worker-main` so the ESM
 * OpenTelemetry instrumentation hook wraps `pg`, `ioredis`, and `node:http`.
 */
export function bootstrapProcessObservability(
  role: "api" | "worker",
  rawEnv: NodeJS.ProcessEnv = process.env,
): void {
  loadWorkspaceEnvFile();

  const serviceName = rawEnv.OTEL_SERVICE_NAME?.trim() || `tenson-${role}`;
  const parsed = observabilityEnvSchema.safeParse(rawEnv);

  if (!parsed.success) {
    // Defer hard validation errors to full `parseApiEnv`/`parseWorkerEnv` so all env issues
    // are reported together; keep logger minimally configured in the meantime.
    configureLogger({
      level: resolveDefaultLogLevel(rawEnv.LOG_LEVEL),
      serviceName,
    });
    return;
  }

  const obsEnv = parsed.data;
  configureLogger({ level: obsEnv.LOG_LEVEL, serviceName });

  const enableAgentObservers = role === "api";
  const observerEnv = enableAgentObservers
    ? agentObserverEnvSchema.safeParse(rawEnv).data
    : undefined;
  initTelemetry({
    observers: observerEnv && agentObservers(observerEnv),
    enableAgentObservers,
    serviceName,
    otlpEndpoint: obsEnv.OTEL_EXPORTER_OTLP_ENDPOINT,
    otlpHeaders: obsEnv.OTEL_EXPORTER_OTLP_HEADERS,
    slowSqlThresholdMs: obsEnv.SLOW_SQL_THRESHOLD_MS,
  });

  initApiSentry({
    dsn: obsEnv.SENTRY_DSN,
    environment: obsEnv.SENTRY_ENVIRONMENT,
    release: obsEnv.SENTRY_RELEASE,
    tracesSampleRate: obsEnv.SENTRY_TRACES_SAMPLE_RATE,
  });
}

/**
 * Flushes and shuts down all active observability sinks (OpenTelemetry, Sentry, Pino)
 * through one unified teardown interface.
 */
export async function shutdownObservability(sentryTimeoutMs = 2_000): Promise<void> {
  const telemetryHandle = activeTelemetryHandle;
  activeTelemetryHandle = null;

  await Promise.allSettled([
    telemetryHandle ? telemetryHandle.shutdown() : Promise.resolve(),
    apiSentryClient.close(sentryTimeoutMs),
  ]);
  logger.flush();
}
