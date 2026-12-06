import { REALTIME_EVENT_TYPES, SESSION_REVOKE_REASONS } from "@workspace/shared";
import { describe, expect, it } from "vitest";

import { createRealtimeSubscription, type EventSourceLike } from "./realtime";

function createFakeEventSource() {
  const listeners = new Map<string, Set<(event: MessageEvent<string>) => void>>();
  let closed = false;

  const source: EventSourceLike = {
    addEventListener(type, listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    close() {
      closed = true;
    },
  };

  return {
    source,
    isClosed: () => closed,
    listenerCount: () => Array.from(listeners.values()).reduce((sum, set) => sum + set.size, 0),
    emit(type: string, data: string) {
      const set = listeners.get(type);
      if (!set) return;
      for (const listener of Array.from(set)) {
        listener({ data } as MessageEvent<string>);
      }
    },
  };
}

describe("Admin SSE realtime subscription dispatcher", () => {
  it("dispatches notice.published and export.completed events while ignoring malformed frames", () => {
    const fake = createFakeEventSource();
    const notices: string[] = [];
    const exports: string[] = [];

    const subscription = createRealtimeSubscription({
      createEventSource: () => fake.source,
      handlers: {
        onNoticePublished: (payload) => notices.push(`${payload.noticeId}:${payload.title}`),
        onExportCompleted: (payload) => exports.push(`${payload.jobId}:${payload.fileName}`),
      },
    });

    expect(fake.listenerCount()).toBe(4);

    // Malformed frame does not throw or trigger callbacks
    fake.emit(REALTIME_EVENT_TYPES.NOTICE_PUBLISHED, "{broken-json");

    fake.emit(
      REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
      JSON.stringify({
        noticeId: 7,
        title: "维护公告",
        noticeType: "announcement",
        publishedAt: "2026-12-06T08:00:00.000Z",
      }),
    );

    fake.emit(
      REALTIME_EVENT_TYPES.EXPORT_COMPLETED,
      JSON.stringify({
        jobId: "exp-1",
        fileName: "audit.xlsx",
        downloadUrl: "/api/files/exp-1",
        completedAt: "2026-12-06T08:01:00.000Z",
      }),
    );

    expect(notices).toEqual(["7:维护公告"]);
    expect(exports).toEqual(["exp-1:audit.xlsx"]);
    expect(fake.isClosed()).toBe(false);

    subscription.close();
    expect(fake.isClosed()).toBe(true);
    expect(fake.listenerCount()).toBe(0);
  });

  it("handles session.revoked once and immediately closes the EventSource to avoid 401 reconnect loops", () => {
    const fake = createFakeEventSource();
    const revokedMessages: string[] = [];

    createRealtimeSubscription({
      createEventSource: () => fake.source,
      handlers: {
        onSessionRevoked: (payload) => revokedMessages.push(payload.message),
      },
    });

    const payload = JSON.stringify({
      reason: SESSION_REVOKE_REASONS.SESSION_REVOKED,
      message: "管理员已强制下线当前会话",
      sessionId: "s-1",
      revokedAt: "2026-12-06T08:05:00.000Z",
    });

    fake.emit(REALTIME_EVENT_TYPES.SESSION_REVOKED, payload);
    fake.emit(REALTIME_EVENT_TYPES.SESSION_REVOKED, payload);

    expect(revokedMessages).toEqual(["管理员已强制下线当前会话"]);
    expect(fake.isClosed()).toBe(true);
    expect(fake.listenerCount()).toBe(0);
  });
});
