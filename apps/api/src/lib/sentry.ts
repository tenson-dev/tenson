import { isSpanContextValid, trace } from "@opentelemetry/api";
import * as Sentry from "@sentry/node";
import type { ErrorEvent, NodeOptions } from "@sentry/node";
import { redactSensitiveData, sanitizeSentryEvent } from "@workspace/shared";

export interface ApiSentryInitOptions {
  readonly dsn?: string;
  readonly environment?: string;
  readonly release?: string;
  readonly tracesSampleRate?: number;
  /** Test seam allowing an in-memory Sentry transport without network calls. */
  readonly transport?: NodeOptions["transport"];
}

export interface ApiSentryHandle {
  readonly enabled: boolean;
  readonly flush: (timeoutMs?: number) => Promise<boolean>;
  readonly close: (timeoutMs?: number) => Promise<boolean>;
}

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

let apiSentryEnabled = false;
let configuredRelease: string | undefined;

/**
 * Strips sensitive HTTP headers/cookies and applies shared redaction to Sentry event payloads
 * before any event leaves the API or Worker process.
 */
export function sanitizeApiSentryEvent<T extends ErrorEvent>(event: T): T {
  return sanitizeSentryEvent(event);
}

export function initApiSentry(options: ApiSentryInitOptions = {}): ApiSentryHandle {
  const dsn = options.dsn?.trim();
  const hasTestTransport = options.transport !== undefined;

  if (!dsn && !hasTestTransport) {
    apiSentryEnabled = false;
    configuredRelease = undefined;
    return {
      enabled: false,
      flush: async () => true,
      close: async () => true,
    };
  }

  const release = options.release?.trim() || undefined;
  const environment = options.environment?.trim() || undefined;
  const tracesSampleRate =
    typeof options.tracesSampleRate === "number" &&
    Number.isFinite(options.tracesSampleRate) &&
    options.tracesSampleRate >= 0 &&
    options.tracesSampleRate <= 1
      ? options.tracesSampleRate
      : 0;

  // `@sentry/node` v11 replaces `skipOpenTelemetrySetup: true` with `enableOpenTelemetrySetup: false`
  // so Sentry never registers a competing global TracerProvider over Milestone 01's OTel `NodeSDK`.
  Sentry.init({
    dsn: dsn || "https://test@sentry.invalid/1",
    environment,
    release,
    tracesSampleRate,
    enableOpenTelemetrySetup: false,
    ...(options.transport ? { transport: options.transport } : {}),
    beforeSend(event) {
      return sanitizeApiSentryEvent(event);
    },
  });

  apiSentryEnabled = true;
  configuredRelease = release;

  return {
    enabled: true,
    flush: (timeoutMs = 2_000) => flushApiSentry(timeoutMs),
    close: (timeoutMs = 2_000) => closeApiSentry(timeoutMs),
  };
}

export function isApiSentryEnabled(): boolean {
  return apiSentryEnabled && Sentry.isEnabled();
}

export function captureApiException(
  error: unknown,
  captureContext?: ApiSentryCaptureContext,
): string | undefined {
  if (!isApiSentryEnabled()) {
    return undefined;
  }

  const spanContext = trace.getActiveSpan()?.spanContext();
  const activeTraceId =
    captureContext?.traceId ??
    (spanContext && isSpanContextValid(spanContext) ? spanContext.traceId : undefined);
  const activeSpanId =
    captureContext?.spanId ??
    (spanContext && isSpanContextValid(spanContext) ? spanContext.spanId : undefined);
  const effectiveRelease = captureContext?.release?.trim() || configuredRelease;

  return Sentry.withScope((scope) => {
    if (captureContext?.requestId) {
      scope.setTag("requestId", captureContext.requestId);
    }
    if (captureContext?.userId) {
      scope.setTag("userId", captureContext.userId);
      scope.setUser({ id: captureContext.userId });
    }
    if (captureContext?.impersonatedBy) {
      scope.setTag("impersonatedBy", captureContext.impersonatedBy);
    }
    if (activeTraceId) {
      scope.setTag("traceId", activeTraceId);
    }
    if (activeSpanId) {
      scope.setTag("spanId", activeSpanId);
    }
    if (effectiveRelease) {
      scope.setTag("release", effectiveRelease);
    }
    if (captureContext?.scope) {
      scope.setTag("scope", captureContext.scope);
    }
    if (captureContext?.method) {
      scope.setTag("method", captureContext.method);
    }
    if (captureContext?.path) {
      scope.setTag("path", captureContext.path);
    }
    if (captureContext?.tags) {
      for (const [key, value] of Object.entries(captureContext.tags)) {
        if (value !== null && value !== undefined && value !== "") {
          scope.setTag(key, String(value));
        }
      }
    }
    if (captureContext?.extra) {
      scope.setExtras(redactSensitiveData(captureContext.extra) as Record<string, unknown>);
    }

    return Sentry.captureException(error);
  });
}

export async function flushApiSentry(timeoutMs = 2_000): Promise<boolean> {
  if (!isApiSentryEnabled()) {
    return true;
  }
  return Sentry.flush(timeoutMs);
}

export async function closeApiSentry(timeoutMs = 2_000): Promise<boolean> {
  if (!apiSentryEnabled) {
    return true;
  }
  apiSentryEnabled = false;
  configuredRelease = undefined;
  return Sentry.close(timeoutMs);
}
