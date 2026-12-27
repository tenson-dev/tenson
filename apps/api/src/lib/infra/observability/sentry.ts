import * as Sentry from "@sentry/node";
import type { ErrorEvent, NodeOptions } from "@sentry/node";
import { createSentryClient, type SentryClientHandle } from "@tenson/shared";

import { getActiveCorrelationContext } from "./context";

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
