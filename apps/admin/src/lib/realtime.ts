import {
  type ExportCompletedPayload,
  type NoticePublishedPayload,
  parseRealtimeEvent,
  REALTIME_EVENT_TYPES,
  type RealtimeConnectedPayload,
  type RealtimeEvent,
  type SessionRevokedPayload,
} from "@workspace/shared";

export interface RealtimeEventHandlers {
  onConnected?: (payload: RealtimeConnectedPayload) => void;
  onSessionRevoked?: (payload: SessionRevokedPayload) => void;
  onNoticePublished?: (payload: NoticePublishedPayload) => void;
  onExportCompleted?: (payload: ExportCompletedPayload) => void;
}

export interface EventSourceLike {
  addEventListener: (type: string, listener: (event: MessageEvent<string>) => void) => void;
  removeEventListener: (type: string, listener: (event: MessageEvent<string>) => void) => void;
  close: () => void;
}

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
    case REALTIME_EVENT_TYPES.EXPORT_COMPLETED:
      handlers.onExportCompleted?.(event.payload);
      return;
  }
}

export interface RealtimeSubscriptionOptions {
  url?: string;
  handlers: RealtimeEventHandlers;
  createEventSource?: (url: string) => EventSourceLike;
}

const SUBSCRIBED_EVENTS = [
  REALTIME_EVENT_TYPES.CONNECTED,
  REALTIME_EVENT_TYPES.SESSION_REVOKED,
  REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
  REALTIME_EVENT_TYPES.EXPORT_COMPLETED,
] as const;

/**
 * Manages a single authenticated browser `EventSource` subscription to `/api/events/stream`.
 * Deduplicates `session.revoked` notifications and closes the stream immediately once revoked
 * so a kicked browser does not loop reconnecting against 401.
 */
export function createRealtimeSubscription(options: RealtimeSubscriptionOptions): {
  close: () => void;
} {
  const url = options.url ?? "/api/events/stream";
  const createEventSource =
    options.createEventSource ??
    ((targetUrl: string) =>
      new EventSource(targetUrl, { withCredentials: true }) as unknown as EventSourceLike);

  const source = createEventSource(url);
  let closed = false;
  let revokedHandled = false;

  const registeredListeners: Array<{
    type: string;
    listener: (event: MessageEvent<string>) => void;
  }> = [];

  const close = () => {
    if (closed) return;
    closed = true;
    for (const { type, listener } of registeredListeners) {
      source.removeEventListener(type, listener);
    }
    registeredListeners.length = 0;
    source.close();
  };

  for (const eventType of SUBSCRIBED_EVENTS) {
    const listener = (messageEvent: MessageEvent<string>) => {
      if (closed) return;
      const parsed = parseRealtimeEvent(eventType, String(messageEvent.data ?? ""));
      if (!parsed) return;

      if (parsed.type === REALTIME_EVENT_TYPES.SESSION_REVOKED) {
        if (revokedHandled) return;
        revokedHandled = true;
        close();
        options.handlers.onSessionRevoked?.(parsed.payload);
        return;
      }

      dispatchRealtimeEvent(parsed, options.handlers);
    };

    source.addEventListener(eventType, listener);
    registeredListeners.push({ type: eventType, listener });
  }

  return { close };
}
