import * as Sentry from "@sentry/react";
import type { BrowserOptions, ErrorEvent } from "@sentry/react";
import { redactSensitiveData, sanitizeSentryEvent } from "@workspace/shared";

export interface AdminSentryInitOptions {
  readonly dsn?: string;
  readonly environment?: string;
  readonly release?: string;
  readonly tracesSampleRate?: number;
  /** Test seam allowing an in-memory Sentry transport without network calls. */
  readonly transport?: BrowserOptions["transport"];
}

export interface AdminSentryHandle {
  readonly enabled: boolean;
  readonly flush: (timeoutMs?: number) => Promise<boolean>;
  readonly close: (timeoutMs?: number) => Promise<boolean>;
}

export interface AdminSentryCaptureContext {
  readonly release?: string | null;
  readonly scope?: string | null;
  readonly route?: string | null;
  readonly tags?: Record<string, string | number | boolean | null | undefined>;
  readonly extra?: Record<string, unknown>;
}

let adminSentryEnabled = false;
let configuredRelease: string | undefined;
let defaultStartupInitialized = false;

function parseOptionalSampleRate(raw: string | undefined): number {
  if (!raw?.trim()) return 0;
  const parsed = Number(raw.trim());
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0;
}

/**
 * Strips sensitive HTTP headers/cookies and applies shared `@workspace/shared` redaction
 * before any browser error event is sent to Sentry.
 */
export function sanitizeAdminSentryEvent<T extends ErrorEvent>(event: T): T {
  return sanitizeSentryEvent(event);
}

export function initAdminSentry(options?: AdminSentryInitOptions): AdminSentryHandle {
  const isDefaultStartupCall = options === undefined;
  if (isDefaultStartupCall && defaultStartupInitialized) {
    return {
      enabled: adminSentryEnabled,
      flush: (timeoutMs = 2_000) => flushAdminSentry(timeoutMs),
      close: (timeoutMs = 2_000) => closeAdminSentry(timeoutMs),
    };
  }

  const env = import.meta.env ?? {};
  const dsn = (options ? options.dsn : env.VITE_SENTRY_DSN)?.trim();
  const hasTestTransport = options?.transport !== undefined;

  if (!dsn && !hasTestTransport) {
    adminSentryEnabled = false;
    configuredRelease = undefined;
    if (isDefaultStartupCall) {
      defaultStartupInitialized = true;
    }
    return {
      enabled: false,
      flush: async () => true,
      close: async () => true,
    };
  }

  const environment = (options ? options.environment : env.VITE_SENTRY_ENVIRONMENT)?.trim();
  const release = (options ? options.release : env.VITE_SENTRY_RELEASE)?.trim();
  const tracesSampleRate =
    options?.tracesSampleRate !== undefined
      ? Number.isFinite(options.tracesSampleRate) &&
        options.tracesSampleRate >= 0 &&
        options.tracesSampleRate <= 1
        ? options.tracesSampleRate
        : 0
      : parseOptionalSampleRate(env.VITE_SENTRY_TRACES_SAMPLE_RATE);

  Sentry.init({
    dsn: dsn || "https://test@sentry.invalid/1",
    ...(environment ? { environment } : {}),
    ...(release ? { release } : {}),
    tracesSampleRate,
    ...(options?.transport ? { transport: options.transport } : {}),
    beforeSend(event) {
      return sanitizeAdminSentryEvent(event);
    },
  });

  adminSentryEnabled = true;
  configuredRelease = release || undefined;
  if (isDefaultStartupCall) {
    defaultStartupInitialized = true;
  }

  return {
    enabled: true,
    flush: (timeoutMs = 2_000) => flushAdminSentry(timeoutMs),
    close: (timeoutMs = 2_000) => closeAdminSentry(timeoutMs),
  };
}

export function isAdminSentryEnabled(): boolean {
  return adminSentryEnabled && Sentry.isEnabled();
}

export function captureAdminException(
  error: unknown,
  captureContext?: AdminSentryCaptureContext,
): string | undefined {
  if (!isAdminSentryEnabled()) {
    return undefined;
  }

  const effectiveRelease = captureContext?.release?.trim() || configuredRelease;

  return Sentry.withScope((scope) => {
    if (effectiveRelease) {
      scope.setTag("release", effectiveRelease);
    }
    if (captureContext?.scope) {
      scope.setTag("scope", captureContext.scope);
    }
    if (captureContext?.route) {
      scope.setTag("route", captureContext.route);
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

export async function flushAdminSentry(timeoutMs = 2_000): Promise<boolean> {
  if (!isAdminSentryEnabled()) {
    return true;
  }
  return Sentry.flush(timeoutMs);
}

export async function closeAdminSentry(timeoutMs = 2_000): Promise<boolean> {
  defaultStartupInitialized = false;
  if (!adminSentryEnabled) {
    return true;
  }
  adminSentryEnabled = false;
  configuredRelease = undefined;
  return Sentry.close(timeoutMs);
}
