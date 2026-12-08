import {
  isSensitiveKey,
  REDACTED_VALUE,
  redactSensitiveData,
  redactSensitiveText,
} from "./redaction";

const SENTRY_STRIPPED_HEADERS = new Set(["authorization", "cookie", "set-cookie", "x-api-key"]);

export interface SentryLikeStackFrame {
  context_line?: string;
  pre_context?: string[];
  post_context?: string[];
}

export interface SentryLikeExceptionEntry {
  value?: string;
  stacktrace?: {
    frames?: SentryLikeStackFrame[];
  };
}

export interface SentryLikeRequest {
  headers?: Record<string, string>;
  cookies?: unknown;
  url?: string;
  query_string?: unknown;
  data?: unknown;
  env?: Record<string, string>;
}

export interface SentryLikeBreadcrumb {
  message?: string;
  data?: Record<string, unknown>;
}

export interface SentryLikeErrorEvent {
  message?: string;
  exception?: {
    values?: SentryLikeExceptionEntry[];
  };
  request?: SentryLikeRequest;
  extra?: Record<string, unknown>;
  contexts?: object;
  user?: object;
  breadcrumbs?: SentryLikeBreadcrumb[];
}

/**
 * Strips credential/session headers and redacts sensitive substrings in remaining header values.
 */
export function sanitizeSentryHeaders(
  headers: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const sanitized: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (SENTRY_STRIPPED_HEADERS.has(key.toLowerCase()) || isSensitiveKey(key)) {
      continue;
    }
    sanitized[key] = redactSensitiveText(value);
  }
  return sanitized;
}

/**
 * Redacts credentials and sensitive query parameters from a URL string using `URL.parse`.
 */
export function sanitizeSentryUrl(rawUrl: string): string {
  const redactedText = redactSensitiveText(rawUrl);
  const parsed = URL.parse(redactedText);
  if (!parsed) {
    return redactedText;
  }
  let mutated = false;
  for (const key of new Set(parsed.searchParams.keys())) {
    if (isSensitiveKey(key)) {
      parsed.searchParams.set(key, REDACTED_VALUE);
      mutated = true;
    }
  }
  return mutated ? parsed.toString() : redactedText;
}

/**
 * Redacts sensitive query parameters from a raw query string (with or without leading `?`).
 */
export function sanitizeSentryQueryString(rawQuery: string): string {
  const trimmed = rawQuery.startsWith("?") ? rawQuery.slice(1) : rawQuery;
  const params = new URLSearchParams(trimmed);
  let mutated = false;
  for (const key of new Set(params.keys())) {
    if (isSensitiveKey(key)) {
      params.set(key, REDACTED_VALUE);
      mutated = true;
    }
  }
  return mutated ? params.toString() : redactSensitiveText(rawQuery);
}

/**
 * Isomorphic Sentry `beforeSend` sanitizer shared by `apps/api` and `apps/admin`.
 * Strips sensitive HTTP headers/cookies and applies `@workspace/shared` redaction before any
 * event leaves the Node or browser runtime.
 */
export function sanitizeSentryEvent<T extends SentryLikeErrorEvent>(event: T): T {
  const next: T = { ...event };

  if (next.message) {
    next.message = redactSensitiveText(next.message);
  }

  if (next.exception?.values) {
    next.exception = {
      ...next.exception,
      values: next.exception.values.map((entry) => ({
        ...entry,
        ...(typeof entry.value === "string" ? { value: redactSensitiveText(entry.value) } : {}),
        ...(entry.stacktrace?.frames
          ? {
              stacktrace: {
                ...entry.stacktrace,
                frames: entry.stacktrace.frames.map((frame) => ({
                  ...frame,
                  ...(typeof frame.context_line === "string"
                    ? { context_line: redactSensitiveText(frame.context_line) }
                    : {}),
                  ...(Array.isArray(frame.pre_context)
                    ? { pre_context: frame.pre_context.map((line) => redactSensitiveText(line)) }
                    : {}),
                  ...(Array.isArray(frame.post_context)
                    ? { post_context: frame.post_context.map((line) => redactSensitiveText(line)) }
                    : {}),
                })),
              },
            }
          : {}),
      })),
    };
  }

  if (next.request) {
    const req = { ...next.request };
    if (req.headers) {
      req.headers = sanitizeSentryHeaders(req.headers);
    }
    if ("cookies" in req) {
      delete req.cookies;
    }
    if (typeof req.url === "string") {
      req.url = sanitizeSentryUrl(req.url);
    }
    if (typeof req.query_string === "string") {
      req.query_string = sanitizeSentryQueryString(req.query_string);
    } else if (req.query_string && typeof req.query_string === "object") {
      req.query_string = redactSensitiveData(req.query_string);
    }
    if (typeof req.data === "string") {
      req.data = redactSensitiveText(req.data);
    } else if (req.data !== undefined) {
      req.data = redactSensitiveData(req.data);
    }
    if (req.env && typeof req.env === "object") {
      req.env = redactSensitiveData(req.env) as Record<string, string>;
    }
    next.request = req;
  }

  if (next.extra) {
    next.extra = redactSensitiveData(next.extra) as Record<string, unknown>;
  }

  if (next.contexts) {
    next.contexts = redactSensitiveData(next.contexts) as NonNullable<T["contexts"]>;
  }

  if (next.user) {
    next.user = redactSensitiveData(next.user) as NonNullable<T["user"]>;
  }

  if (next.breadcrumbs) {
    next.breadcrumbs = next.breadcrumbs.map((crumb) => ({
      ...crumb,
      ...(typeof crumb.message === "string" ? { message: redactSensitiveText(crumb.message) } : {}),
      ...(crumb.data ? { data: redactSensitiveData(crumb.data) as Record<string, unknown> } : {}),
    }));
  }

  return next;
}
