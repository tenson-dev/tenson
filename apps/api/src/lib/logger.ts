import { AsyncLocalStorage } from "node:async_hooks";

import { isSpanContextValid, trace } from "@opentelemetry/api";
import {
  PINO_REDACT_PATHS,
  REDACTED_VALUE,
  redactSensitiveData,
  redactSensitiveText,
} from "@workspace/shared";
import pino, { type DestinationStream, type Logger, type LoggerOptions } from "pino";

export type LogLevel = "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";

export interface RequestLogContext {
  requestId: string;
  userId?: string | null;
  impersonatedBy?: string | null;
}

export interface CreateLoggerOptions {
  readonly level?: LogLevel;
  readonly serviceName?: string;
  readonly destination?: DestinationStream;
}

const VALID_LOG_LEVELS = new Set<LogLevel>([
  "fatal",
  "error",
  "warn",
  "info",
  "debug",
  "trace",
  "silent",
]);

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

export function resolveDefaultLogLevel(raw = process.env.LOG_LEVEL): LogLevel {
  const normalized = raw?.trim().toLowerCase();
  if (normalized && VALID_LOG_LEVELS.has(normalized as LogLevel)) {
    return normalized as LogLevel;
  }
  return "info";
}

function sanitizeErrorRecord(error: Error): Record<string, unknown> {
  const ownProps: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(error)) {
    ownProps[key] = value;
  }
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
    options.serviceName ?? (process.env.OTEL_SERVICE_NAME?.trim() || "tanstack-admin-api");

  const pinoOptions: LoggerOptions = {
    level: options.level ?? resolveDefaultLogLevel(),
    base: { service: serviceName },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: [...PINO_REDACT_PATHS],
      censor: REDACTED_VALUE,
    },
    mixin() {
      const fields: Record<string, unknown> = {};
      const ctx = requestLogContextStorage.getStore();
      if (ctx) {
        fields.requestId = ctx.requestId;
        fields.userId = ctx.userId ?? null;
        fields.impersonatedBy = ctx.impersonatedBy ?? null;
      }

      const spanContext = trace.getActiveSpan()?.spanContext();
      if (spanContext && isSpanContextValid(spanContext)) {
        fields.traceId = spanContext.traceId;
        fields.spanId = spanContext.spanId;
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
