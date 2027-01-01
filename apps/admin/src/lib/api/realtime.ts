import {
  EventStreamContentType,
  type FetchEventSourceInit,
  fetchEventSource,
} from "@microsoft/fetch-event-source";
import {
  type ExportCompletedPayload,
  type ImportCompletedPayload,
  type ImportProgressPayload,
  type NoticePublishedPayload,
  type NoticeRevokedPayload,
  type NotificationCreatedPayload,
  type NotificationReadPayload,
  parseRealtimeEvent,
  REALTIME_EVENT_TYPES,
  type RealtimeConnectedPayload,
  type RealtimeEvent,
  type ServerShutdownPayload,
  type SessionRevokedPayload,
} from "@tenson/shared";

import { getBrowserApiHeaders } from "../../i18n/browser-regional-preferences";

export type RealtimeConnectionState = "connecting" | "connected" | "reconnecting" | "offline";

export interface RealtimeEventHandlers {
  onConnected?: (payload: RealtimeConnectedPayload) => void;
  onReconnected?: (payload: RealtimeConnectedPayload) => void;
  onSessionRevoked?: (payload: SessionRevokedPayload) => void;
  onApprovalChanged?: () => void;
  onNotificationCreated?: (payload: NotificationCreatedPayload) => void;
  onNotificationRead?: (payload: NotificationReadPayload) => void;
  onNoticePublished?: (payload: NoticePublishedPayload) => void;
  onNoticeRevoked?: (payload: NoticeRevokedPayload) => void;
  onExportCompleted?: (payload: ExportCompletedPayload) => void;
  onImportProgress?: (payload: ImportProgressPayload) => void;
  onImportCompleted?: (payload: ImportCompletedPayload) => void;
  onServerShutdown?: (payload: ServerShutdownPayload) => void;
  onAuthError?: (status: 401 | 403) => void;
  onConnectionStateChange?: (state: RealtimeConnectionState) => void;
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
    case REALTIME_EVENT_TYPES.APPROVAL_CHANGED:
      handlers.onApprovalChanged?.();
      return;
    case REALTIME_EVENT_TYPES.NOTIFICATION_CREATED:
      handlers.onNotificationCreated?.(event.payload);
      return;
    case REALTIME_EVENT_TYPES.NOTIFICATION_READ:
      handlers.onNotificationRead?.(event.payload);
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
    case REALTIME_EVENT_TYPES.IMPORT_PROGRESS:
      handlers.onImportProgress?.(event.payload);
      return;
    case REALTIME_EVENT_TYPES.IMPORT_COMPLETED:
      handlers.onImportCompleted?.(event.payload);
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
  /** Fraction of backoff window randomized to prevent reconnect thundering herds (default 0.5). */
  jitterRatio?: number;
  /** Injectable PRNG returning `[0, 1)` for deterministic backoff jitter testing. */
  random?: () => number;
  /** Injectable online/offline event target (defaults to `window` in browser environments). */
  networkTarget?: Pick<EventTarget, "addEventListener" | "removeEventListener"> | null;
  /** Injectable online check (defaults to `navigator.onLine`). */
  isOnline?: () => boolean;
  fetchImpl?: typeof fetch;
  startStream?: (url: string, init: FetchEventSourceInit) => Promise<void>;
}

/**
 * Manages a single authenticated SSE subscription to `/api/events/stream` via
 * `@microsoft/fetch-event-source`. Stops immediately on 401/403 (invoking `onAuthError`)
 * and on `session.revoked`, applies jittered bounded exponential backoff on transient failures,
 * pauses retries while offline, preserves `Last-Event-ID` across offline/online reconnects,
 * and signals `onReconnected` so callers can reconcile missed state.
 */
export function createRealtimeSubscription(options: RealtimeSubscriptionOptions): {
  close: () => void;
} {
  const url = options.url ?? "/api/events/stream";
  const baseRetryDelayMs = Math.max(100, options.baseRetryDelayMs ?? 1_000);
  const maxRetryDelayMs = Math.max(baseRetryDelayMs, options.maxRetryDelayMs ?? 30_000);
  const jitterRatio = Math.max(0, Math.min(1, options.jitterRatio ?? 0.5));
  const random = options.random ?? Math.random;
  const startStream = options.startStream ?? fetchEventSource;
  const networkTarget =
    options.networkTarget !== undefined
      ? options.networkTarget
      : typeof window !== "undefined"
        ? window
        : null;
  const checkOnline =
    options.isOnline ??
    (() => (typeof navigator !== "undefined" ? navigator.onLine !== false : true));

  let closed = false;
  let revokedHandled = false;
  let retryAttempt = 0;
  let pendingServerShutdownRetryMs: number | null = null;
  let activeController: AbortController | null = null;
  let lastEventId: string | null = null;
  let hasConnectedOnce = false;
  let connectionState: RealtimeConnectionState = checkOnline() ? "connecting" : "offline";

  const setConnectionState = (next: RealtimeConnectionState) => {
    if (connectionState === next) return;
    connectionState = next;
    options.handlers.onConnectionStateChange?.(next);
  };

  const computeJitteredDelay = (targetMs: number): number => {
    const sample = Math.max(0, Math.min(1, random()));
    const minFactor = 1 - jitterRatio;
    return Math.max(100, Math.round(targetMs * (minFactor + sample * jitterRatio)));
  };

  const abortActiveStream = () => {
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
  };

  const startConnection = () => {
    if (closed || !checkOnline()) {
      return;
    }
    abortActiveStream();
    const controller = new AbortController();
    activeController = controller;
    setConnectionState(hasConnectedOnce ? "reconnecting" : "connecting");

    // Use lowercase `"last-event-id"` so `@microsoft/fetch-event-source` updates the same
    // header key in-place on subsequent events instead of emitting duplicate headers (`0, 1`).
    const headers: Record<string, string> = {
      ...getBrowserApiHeaders(),
      ...(lastEventId ? { "last-event-id": lastEventId } : {}),
    };

    void startStream(url, {
      credentials: "include",
      headers,
      openWhenHidden: true,
      signal: controller.signal,
      ...(options.fetchImpl ? { fetch: options.fetchImpl } : {}),
      async onopen(response) {
        if (controller.signal.aborted || closed) return;
        const contentType = response.headers.get("content-type") ?? "";
        if (response.ok && contentType.toLowerCase().includes(EventStreamContentType)) {
          retryAttempt = 0;
          setConnectionState("connected");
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
        if (closed || controller.signal.aborted) return;
        const trimmedId = message.id?.trim();
        if (trimmedId && /^\d+$/.test(trimmedId)) {
          lastEventId = trimmedId;
        }
        if (!message.event) return;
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
            const baseShutdownMs = Math.min(
              maxRetryDelayMs,
              Math.max(100, parsed.payload.retryAfterMs),
            );
            const jitterBonus = Math.round(
              Math.max(0, Math.min(1, random())) * Math.min(baseShutdownMs, 1_000) * jitterRatio,
            );
            pendingServerShutdownRetryMs = Math.min(maxRetryDelayMs, baseShutdownMs + jitterBonus);
          }
          options.handlers.onServerShutdown?.(parsed.payload);
          return;
        }

        if (parsed.type === REALTIME_EVENT_TYPES.CONNECTED) {
          const isReconnect = hasConnectedOnce;
          hasConnectedOnce = true;
          setConnectionState("connected");
          options.handlers.onConnected?.(parsed.payload);
          if (isReconnect) {
            options.handlers.onReconnected?.(parsed.payload);
          }
          return;
        }

        dispatchRealtimeEvent(parsed, options.handlers);
      },
      onclose() {
        if (!closed && !controller.signal.aborted && checkOnline()) {
          setConnectionState("reconnecting");
          throw new RetriableRealtimeError("Realtime stream closed unexpectedly");
        }
      },
      onerror(err) {
        if (closed || controller.signal.aborted || err instanceof FatalRealtimeError) {
          throw err;
        }
        if (!checkOnline()) {
          abortActiveStream();
          setConnectionState("offline");
          throw new FatalRealtimeError("Realtime stream paused while offline");
        }
        setConnectionState("reconnecting");
        if (pendingServerShutdownRetryMs !== null) {
          const delayMs = pendingServerShutdownRetryMs;
          pendingServerShutdownRetryMs = null;
          return delayMs;
        }
        const cappedMs = Math.min(maxRetryDelayMs, baseRetryDelayMs * 2 ** retryAttempt);
        retryAttempt += 1;
        return computeJitteredDelay(cappedMs);
      },
    }).catch(() => {
      // Expected on explicit abort, offline pause, or fatal auth rejection.
    });
  };

  const handleOffline = () => {
    if (closed) return;
    abortActiveStream();
    setConnectionState("offline");
  };

  const handleOnline = () => {
    if (closed || !checkOnline()) return;
    retryAttempt = 0;
    pendingServerShutdownRetryMs = null;
    startConnection();
  };

  const close = () => {
    if (closed) return;
    closed = true;
    networkTarget?.removeEventListener("offline", handleOffline);
    networkTarget?.removeEventListener("online", handleOnline);
    abortActiveStream();
  };

  networkTarget?.addEventListener("offline", handleOffline);
  networkTarget?.addEventListener("online", handleOnline);

  options.handlers.onConnectionStateChange?.(connectionState);
  if (checkOnline()) {
    startConnection();
  }

  return { close };
}
