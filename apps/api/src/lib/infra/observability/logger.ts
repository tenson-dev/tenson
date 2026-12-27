import type { SlowQueryEvent } from "@tenson/db";
import { REDACTED_VALUE, redactSensitiveData, redactSensitiveText } from "@tenson/shared";
import { PINO_REDACT_PATHS } from "@tenson/shared/log-redaction";
import pino, { type DestinationStream, type Logger, type LoggerOptions } from "pino";

import { getActiveCorrelationContext } from "./context";

export type LogLevel = "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";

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
