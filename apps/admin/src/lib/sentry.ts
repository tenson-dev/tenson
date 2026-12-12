import * as Sentry from "@sentry/react";
import type { BrowserOptions, ErrorEvent } from "@sentry/react";
import {
  createSentryClient,
  parseSampleRate,
  type SentryClient,
  type SentryClientHandle,
} from "@workspace/shared";

export interface AdminSentryInitOptions {
  readonly dsn?: string;
  readonly environment?: string;
  readonly release?: string;
  readonly tracesSampleRate?: number;
  /** Test seam allowing an in-memory Sentry transport without network calls. */
  readonly transport?: BrowserOptions["transport"];
}

export type AdminSentryHandle = SentryClientHandle;

export interface AdminSentryCaptureContext {
  readonly release?: string | null;
  readonly scope?: string | null;
  readonly route?: string | null;
  readonly tags?: Record<string, string | number | boolean | null | undefined>;
  readonly extra?: Record<string, unknown>;
  readonly deduplicateObject?: boolean;
}

let adminSentryClient: SentryClient<BrowserOptions> | undefined;

function createAdminSentryClient() {
  return createSentryClient<BrowserOptions, ErrorEvent>({
    init: (options) => {
      Sentry.init(options);
    },
    isEnabled: () => Sentry.isEnabled(),
    withScope: (fn) => Sentry.withScope((scope) => fn(scope)),
    captureException: (error) => Sentry.captureException(error),
    flush: (timeoutMs) => Sentry.flush(timeoutMs),
    close: (timeoutMs) => Sentry.close(timeoutMs),
  });
}

export function initAdminSentry(options?: AdminSentryInitOptions): AdminSentryHandle {
  adminSentryClient ??= createAdminSentryClient();
  const client = adminSentryClient;
  // Repeated default startup calls (e.g. multiple router instantiations) remain idempotent.
  if (options === undefined && client.isEnabled()) {
    return {
      enabled: true,
      flush: (timeoutMs) => client.flush(timeoutMs),
      close: (timeoutMs) => client.close(timeoutMs),
    };
  }

  const env = import.meta.env ?? {};
  const dsn = options ? options.dsn : env.VITE_SENTRY_DSN;
  const environment = options ? options.environment : env.VITE_SENTRY_ENVIRONMENT;
  const release = options ? options.release : env.VITE_SENTRY_RELEASE;
  const tracesSampleRate =
    options?.tracesSampleRate !== undefined
      ? options.tracesSampleRate
      : parseSampleRate(env.VITE_SENTRY_TRACES_SAMPLE_RATE);

  return client.init({
    dsn,
    environment,
    release,
    tracesSampleRate,
    hasCustomTransport: options?.transport !== undefined,
    extraInitOptions: options?.transport ? { transport: options.transport } : undefined,
  });
}

export function isAdminSentryEnabled(): boolean {
  return adminSentryClient?.isEnabled() ?? false;
}

export function captureAdminException(
  error: unknown,
  captureContext?: AdminSentryCaptureContext,
): string | undefined {
  return adminSentryClient?.captureException(error, {
    release: captureContext?.release,
    scope: captureContext?.scope,
    deduplicateObject: captureContext?.deduplicateObject,
    tags: {
      ...(captureContext?.route ? { route: captureContext.route } : {}),
      ...captureContext?.tags,
    },
    extra: captureContext?.extra,
  });
}

export function flushAdminSentry(timeoutMs = 2_000): Promise<boolean> {
  return adminSentryClient?.flush(timeoutMs) ?? Promise.resolve(true);
}

export function closeAdminSentry(timeoutMs = 2_000): Promise<boolean> {
  return adminSentryClient?.close(timeoutMs) ?? Promise.resolve(true);
}
