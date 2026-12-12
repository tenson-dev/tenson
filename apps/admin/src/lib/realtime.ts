import {
  EventStreamContentType,
  type FetchEventSourceInit,
  fetchEventSource,
} from "@microsoft/fetch-event-source";
import {
  type ExportCompletedPayload,
  type NoticePublishedPayload,
  type NoticeRevokedPayload,
  parseRealtimeEvent,
  REALTIME_EVENT_TYPES,
  type RealtimeConnectedPayload,
  type RealtimeEvent,
  type ServerShutdownPayload,
  type SessionRevokedPayload,
} from "@workspace/shared";

import { getBrowserApiHeaders } from "../i18n/browser-regional-preferences";

export interface RealtimeEventHandlers {
  onConnected?: (payload: RealtimeConnectedPayload) => void;
  onSessionRevoked?: (payload: SessionRevokedPayload) => void;
  onNoticePublished?: (payload: NoticePublishedPayload) => void;
  onNoticeRevoked?: (payload: NoticeRevokedPayload) => void;
  onExportCompleted?: (payload: ExportCompletedPayload) => void;
  onServerShutdown?: (payload: ServerShutdownPayload) => void;
  onAuthError?: (status: 401 | 403) => void;
}

class FatalRealtimeError extends Error {}
class RetriableRealtimeError extends Error {}

export function dispatchRealtimeEvent(event: RealtimeEvent, handlers: RealtimeEventHandlers): void {
  switch (event.type) {
    case REALTIME_EVENT_TYPES.CONNECTED:
      handlers.onConnected?.(event.payload);
      return;
    case REALTIME_EVENT_TYPES.SESSION_REVOKED:
      handlers.onSessionRevoked?.(event.payload);
      return;
    case REALTIME_EVENT_TYPES.NOTICE_PUBLISHED:
      handlers.onNoticePublished?.(event.payload);
      return;
    case REALTIME_EVENT_TYPES.NOTICE_REVOKED:
      handlers.onNoticeRevoked?.(event.payload);
      return;
    case REALTIME_EVENT_TYPES.EXPORT_COMPLETED:
      handlers.onExportCompleted?.(event.payload);
      return;
    case REALTIME_EVENT_TYPES.SERVER_SHUTDOWN:
      handlers.onServerShutdown?.(event.payload);
      return;
  }
}

export interface RealtimeSubscriptionOptions {
  url?: string;
  handlers: RealtimeEventHandlers;
  baseRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  fetchImpl?: typeof fetch;
  startStream?: (url: string, init: FetchEventSourceInit) => Promise<void>;
}

/**
 * Manages a single authenticated SSE subscription to `/api/events/stream` via
 * `@microsoft/fetch-event-source`. Stops immediately on 401/403 (invoking `onAuthError`)
 * and on `session.revoked`, while applying bounded exponential backoff on transient failures.
 */
export function createRealtimeSubscription(options: RealtimeSubscriptionOptions): {
  close: () => void;
} {
  const url = options.url ?? "/api/events/stream";
  const baseRetryDelayMs = Math.max(100, options.baseRetryDelayMs ?? 1_000);
  const maxRetryDelayMs = Math.max(baseRetryDelayMs, options.maxRetryDelayMs ?? 30_000);
  const startStream = options.startStream ?? fetchEventSource;

  const controller = new AbortController();
  let closed = false;
  let revokedHandled = false;
  let retryAttempt = 0;
  let pendingServerShutdownRetryMs: number | null = null;

  const close = () => {
    if (closed) return;
    closed = true;
    controller.abort();
  };

  void startStream(url, {
    credentials: "include",
    headers: getBrowserApiHeaders(),
    openWhenHidden: true,
    signal: controller.signal,
    ...(options.fetchImpl ? { fetch: options.fetchImpl } : {}),
    async onopen(response) {
      const contentType = response.headers.get("content-type") ?? "";
      if (response.ok && contentType.toLowerCase().includes(EventStreamContentType)) {
        retryAttempt = 0;
        return;
      }

      if (response.status === 401 || response.status === 403) {
        close();
        options.handlers.onAuthError?.(response.status);
        throw new FatalRealtimeError(`Realtime stream unauthorized (${response.status})`);
      }

      if (response.status >= 400 && response.status < 500 && response.status !== 429) {
        close();
        throw new FatalRealtimeError(`Realtime stream rejected (${response.status})`);
      }

      throw new RetriableRealtimeError(`Realtime stream transient failure (${response.status})`);
    },
    onmessage(message) {
      if (closed || !message.event) return;
      const parsed = parseRealtimeEvent(message.event, message.data);
      if (!parsed) return;

      if (parsed.type === REALTIME_EVENT_TYPES.SESSION_REVOKED) {
        if (revokedHandled) return;
        revokedHandled = true;
        close();
        options.handlers.onSessionRevoked?.(parsed.payload);
        return;
      }

      if (parsed.type === REALTIME_EVENT_TYPES.SERVER_SHUTDOWN) {
        retryAttempt = 0;
        if (typeof parsed.payload.retryAfterMs === "number") {
          pendingServerShutdownRetryMs = Math.min(
            maxRetryDelayMs,
            Math.max(100, parsed.payload.retryAfterMs),
          );
        }
        options.handlers.onServerShutdown?.(parsed.payload);
        return;
      }

      dispatchRealtimeEvent(parsed, options.handlers);
    },
    onclose() {
      if (!closed) {
        throw new RetriableRealtimeError("Realtime stream closed unexpectedly");
      }
    },
    onerror(err) {
      if (closed || err instanceof FatalRealtimeError) {
        throw err;
      }
      if (pendingServerShutdownRetryMs !== null) {
        const delayMs = pendingServerShutdownRetryMs;
        pendingServerShutdownRetryMs = null;
        return delayMs;
      }
      const delayMs = Math.min(maxRetryDelayMs, baseRetryDelayMs * 2 ** retryAttempt);
      retryAttempt += 1;
      return delayMs;
    },
  }).catch(() => {
    // Expected on explicit abort or fatal auth rejection; reconnection is governed by `onerror`.
  });

  return { close };
}
