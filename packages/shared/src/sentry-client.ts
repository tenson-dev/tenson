import { redactSensitiveData } from "./redaction";
import { sanitizeSentryEvent, type SentryLikeErrorEvent } from "./sentry-redaction";

export interface SentrySdkScope {
  setTag: (key: string, value: string) => void;
  setUser: (user: { id: string }) => void;
  setExtras: (extras: Record<string, unknown>) => void;
}

export interface SentrySdkInitBaseOptions<TEvent extends SentryLikeErrorEvent> {
  dsn: string;
  environment?: string;
  release?: string;
  tracesSampleRate: number;
  beforeSend: (event: TEvent) => TEvent | null;
}

export interface SentrySdkAdapter<
  TExtraInitOptions extends object,
  TEvent extends SentryLikeErrorEvent,
> {
  init: (options: SentrySdkInitBaseOptions<TEvent> & Partial<TExtraInitOptions>) => void;
  isEnabled: () => boolean;
  withScope: <T>(fn: (scope: SentrySdkScope) => T) => T;
  captureException: (error: unknown) => string | undefined;
  flush: (timeoutMs: number) => Promise<boolean>;
  close: (timeoutMs: number) => Promise<boolean>;
}

export interface SentryClientInitOptions<TExtraInitOptions extends object> {
  readonly dsn?: string;
  readonly environment?: string;
  readonly release?: string;
  readonly tracesSampleRate?: number;
  readonly hasCustomTransport?: boolean;
  readonly extraInitOptions?: Partial<TExtraInitOptions>;
}

export interface SentryClientHandle {
  readonly enabled: boolean;
  readonly flush: (timeoutMs?: number) => Promise<boolean>;
  readonly close: (timeoutMs?: number) => Promise<boolean>;
}

export interface SentryCaptureOptions {
  readonly release?: string | null;
  readonly scope?: string | null;
  readonly userId?: string | null;
  readonly tags?: Record<string, string | number | boolean | null | undefined>;
  readonly extra?: Record<string, unknown>;
  /**
   * When `true`, suppresses duplicate reports for the same Error object reference
   * (useful when multiple UI error boundaries observe the same thrown error).
   */
  readonly deduplicateObject?: boolean;
}

export interface SentryClient<TExtraInitOptions extends object> {
  init: (options?: SentryClientInitOptions<TExtraInitOptions>) => SentryClientHandle;
  isEnabled: () => boolean;
  captureException: (error: unknown, context?: SentryCaptureOptions) => string | undefined;
  flush: (timeoutMs?: number) => Promise<boolean>;
  close: (timeoutMs?: number) => Promise<boolean>;
}

const TEST_FALLBACK_DSN = "https://test@sentry.invalid/1";

export function clampSampleRate(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : 0;
}

export function parseSampleRate(raw: string | undefined): number {
  if (!raw?.trim()) return 0;
  return clampSampleRate(Number(raw.trim()));
}

/**
 * Zero-dependency isomorphic Sentry lifecycle module shared by `@sentry/node` (`apps/api`)
 * and `@sentry/react` (`apps/admin`). Encapsulates DSN/transport gating, `[0, 1]` sample-rate
 * clamping, `beforeSend` event sanitization, scope tag/extra redaction, optional object-identity
 * deduplication, and instance-scoped shutdown state.
 */
export function createSentryClient<
  TExtraInitOptions extends object = object,
  TEvent extends SentryLikeErrorEvent = SentryLikeErrorEvent,
>(adapter: SentrySdkAdapter<TExtraInitOptions, TEvent>): SentryClient<TExtraInitOptions> {
  let enabled = false;
  let configuredRelease: string | undefined;
  let reportedObjects = new WeakSet<object>();

  const flush = async (timeoutMs = 2_000): Promise<boolean> => {
    if (!enabled || !adapter.isEnabled()) {
      return true;
    }
    return adapter.flush(timeoutMs);
  };

  const close = async (timeoutMs = 2_000): Promise<boolean> => {
    reportedObjects = new WeakSet<object>();
    if (!enabled) {
      return true;
    }
    enabled = false;
    configuredRelease = undefined;
    return adapter.close(timeoutMs);
  };

  return {
    init(options: SentryClientInitOptions<TExtraInitOptions> = {}): SentryClientHandle {
      const dsn = options.dsn?.trim();
      if (!dsn && !options.hasCustomTransport) {
        enabled = false;
        configuredRelease = undefined;
        return {
          enabled: false,
          flush: async () => true,
          close: async () => true,
        };
      }

      const environment = options.environment?.trim() || undefined;
      const release = options.release?.trim() || undefined;
      const tracesSampleRate = clampSampleRate(options.tracesSampleRate);

      adapter.init({
        ...options.extraInitOptions,
        dsn: dsn || TEST_FALLBACK_DSN,
        ...(environment ? { environment } : {}),
        ...(release ? { release } : {}),
        tracesSampleRate,
        beforeSend(event) {
          return sanitizeSentryEvent(event);
        },
      } as SentrySdkInitBaseOptions<TEvent> & Partial<TExtraInitOptions>);

      enabled = true;
      configuredRelease = release;

      return {
        enabled: true,
        flush,
        close,
      };
    },

    isEnabled(): boolean {
      return enabled && adapter.isEnabled();
    },

    captureException(error: unknown, context?: SentryCaptureOptions): string | undefined {
      if (!enabled || !adapter.isEnabled()) {
        return undefined;
      }

      if (context?.deduplicateObject && error && typeof error === "object") {
        if (reportedObjects.has(error)) {
          return undefined;
        }
        reportedObjects.add(error);
      }

      const effectiveRelease = context?.release?.trim() || configuredRelease;

      return adapter.withScope((scope) => {
        if (context?.userId) {
          scope.setTag("userId", context.userId);
          scope.setUser({ id: context.userId });
        }
        if (effectiveRelease) {
          scope.setTag("release", effectiveRelease);
        }
        if (context?.scope) {
          scope.setTag("scope", context.scope);
        }
        if (context?.tags) {
          for (const [key, value] of Object.entries(context.tags)) {
            if (value !== null && value !== undefined && value !== "") {
              scope.setTag(key, String(value));
            }
          }
        }
        if (context?.extra) {
          scope.setExtras(redactSensitiveData(context.extra) as Record<string, unknown>);
        }

        return adapter.captureException(error);
      });
    },

    flush,
    close,
  };
}
