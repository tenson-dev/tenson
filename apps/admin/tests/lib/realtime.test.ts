import type { FetchEventSourceInit } from "@microsoft/fetch-event-source";
import { REALTIME_EVENT_TYPES, SESSION_REVOKE_REASONS } from "@tenson/shared";
import { describe, expect, it } from "vitest";

import { createRealtimeSubscription } from "@/lib/api/realtime";

function createHarness() {
  const calls: Array<{ url: string; init: FetchEventSourceInit }> = [];

  const startStream = async (url: string, init: FetchEventSourceInit) => {
    calls.push({ url, init });
  };

  return {
    startStream,
    calls,
    getInit: () => {
      const latest = calls.at(-1)?.init;
      if (!latest) {
        throw new Error("Expected startStream to be invoked");
      }
      return latest;
    },
    emit(event: string, data: string, id = "") {
      calls.at(-1)?.init.onmessage?.({ id, event, data });
    },
  };
}

describe("Admin SSE realtime subscription dispatcher", () => {
  it("dispatches notice.published and export.completed events while ignoring malformed frames", () => {
    const harness = createHarness();
    const notices: string[] = [];
    const exports: string[] = [];

    const subscription = createRealtimeSubscription({
      startStream: harness.startStream,
      handlers: {
        onNoticePublished: (payload) =>
          notices.push([payload.noticeId, payload.publicationNumber, payload.title].join(":")),
        onNoticeRevoked: ({ noticeId, publicationNumber }) =>
          notices.push(["revoked", noticeId, publicationNumber].join(":")),
        onExportCompleted: (payload) => exports.push(`${payload.jobId}:${payload.fileName}`),
      },
    });

    const init = harness.getInit();
    expect(init.credentials).toBe("include");
    expect(init.signal?.aborted).toBe(false);

    // Malformed frame does not throw or trigger callbacks
    harness.emit(REALTIME_EVENT_TYPES.NOTICE_PUBLISHED, "{broken-json");

    harness.emit(
      REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
      JSON.stringify({
        noticeId: 7,
        publicationNumber: 2,
        title: "维护公告",
        noticeType: "announcement",
        publishedAt: "2026-12-06T08:00:00.000Z",
      }),
    );

    harness.emit(
      REALTIME_EVENT_TYPES.EXPORT_COMPLETED,
      JSON.stringify({
        jobId: "exp-1",
        fileName: "audit.xlsx",
        downloadUrl: "/api/files/exp-1",
        completedAt: "2026-12-06T08:01:00.000Z",
      }),
    );

    harness.emit(REALTIME_EVENT_TYPES.NOTICE_REVOKED, JSON.stringify({ noticeId: 0 }));
    harness.emit(REALTIME_EVENT_TYPES.NOTICE_REVOKED, JSON.stringify({ noticeId: 7 }));
    harness.emit(
      REALTIME_EVENT_TYPES.NOTICE_REVOKED,
      JSON.stringify({ noticeId: 7, publicationNumber: 1 }),
    );
    expect(notices).toEqual(["7:2:维护公告", "revoked:7:1"]);
    expect(exports).toEqual(["exp-1:audit.xlsx"]);
    expect(init.signal?.aborted).toBe(false);

    subscription.close();
    expect(init.signal?.aborted).toBe(true);
  });

  it("handles session.revoked once and immediately aborts the stream to avoid reconnect loops", () => {
    const harness = createHarness();
    const revokedMessages: string[] = [];

    createRealtimeSubscription({
      startStream: harness.startStream,
      handlers: {
        onSessionRevoked: (payload) => revokedMessages.push(payload.message),
      },
    });

    const payload = JSON.stringify({
      reason: SESSION_REVOKE_REASONS.SESSION_REVOKED,
      messageKey: "sessionRevocation.forced",
      message: "管理员已强制下线当前会话",
      sessionId: "s-1",
      revokedAt: "2026-12-06T08:05:00.000Z",
    });

    harness.emit(REALTIME_EVENT_TYPES.SESSION_REVOKED, payload);
    harness.emit(REALTIME_EVENT_TYPES.SESSION_REVOKED, payload);

    expect(revokedMessages).toEqual(["管理员已强制下线当前会话"]);
    expect(harness.getInit().signal?.aborted).toBe(true);
  });

  it("stops reconnecting and notifies onAuthError when server responds with 401/403", async () => {
    const harness = createHarness();
    const authErrors: Array<401 | 403> = [];

    createRealtimeSubscription({
      startStream: harness.startStream,
      handlers: {
        onAuthError: (status) => authErrors.push(status),
      },
    });

    const init = harness.getInit();
    let openError: unknown;
    try {
      await init.onopen?.(new Response(null, { status: 401 }));
    } catch (error) {
      openError = error;
    }

    expect(openError).toBeInstanceOf(Error);
    expect(authErrors).toEqual([401]);
    expect(init.signal?.aborted).toBe(true);
    expect(() => init.onerror?.(openError)).toThrow();
  });

  it("applies bounded jittered exponential backoff on transient failures and resets after healthy open", async () => {
    const harness = createHarness();

    // random() => 1.0 selects the upper bound of the jitter window [0.5 * cap, cap].
    createRealtimeSubscription({
      startStream: harness.startStream,
      baseRetryDelayMs: 500,
      maxRetryDelayMs: 1_500,
      jitterRatio: 0.5,
      random: () => 1,
      handlers: {},
    });

    const init = harness.getInit();
    expect(init.onerror?.(new Error("network down"))).toBe(500);
    expect(init.onerror?.(new Error("network down"))).toBe(1_000);
    expect(init.onerror?.(new Error("network down"))).toBe(1_500);
    expect(init.onerror?.(new Error("network down"))).toBe(1_500);

    await init.onopen?.(
      new Response(null, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      }),
    );

    expect(init.onerror?.(new Error("transient drop"))).toBe(500);

    // random() => 0.0 selects the lower bound (50% of cap) to spread reconnect thundering herds.
    const jitteredHarness = createHarness();
    createRealtimeSubscription({
      startStream: jitteredHarness.startStream,
      baseRetryDelayMs: 1_000,
      maxRetryDelayMs: 4_000,
      jitterRatio: 0.5,
      random: () => 0,
      handlers: {},
    });
    expect(jitteredHarness.getInit().onerror?.(new Error("drop 1"))).toBe(500);
    expect(jitteredHarness.getInit().onerror?.(new Error("drop 2"))).toBe(1_000);
  });

  it("handles server.shutdown silently for rolling restarts without aborting or firing session.revoked", () => {
    const harness = createHarness();
    const shutdownReasons: string[] = [];
    const revoked: string[] = [];
    const authErrors: number[] = [];

    createRealtimeSubscription({
      startStream: harness.startStream,
      baseRetryDelayMs: 500,
      maxRetryDelayMs: 5_000,
      jitterRatio: 0,
      handlers: {
        onServerShutdown: (payload) => shutdownReasons.push(payload.reason),
        onSessionRevoked: (payload) => revoked.push(payload.message),
        onAuthError: (status) => authErrors.push(status),
      },
    });

    const init = harness.getInit();
    // Simulate previous backoff escalation
    expect(init.onerror?.(new Error("transient"))).toBe(500);
    expect(init.onerror?.(new Error("transient"))).toBe(1_000);

    harness.emit(
      REALTIME_EVENT_TYPES.SERVER_SHUTDOWN,
      JSON.stringify({
        reason: "draining",
        retryAfterMs: 1_200,
        shuttingDownAt: "2026-12-08T12:00:00.000Z",
      }),
    );

    expect(shutdownReasons).toEqual(["draining"]);
    expect(revoked).toEqual([]);
    expect(authErrors).toEqual([]);
    expect(init.signal?.aborted).toBe(false);

    // Stream closes cleanly right after server.shutdown and triggers reconnect using retryAfterMs
    expect(() => init.onclose?.()).toThrow(/closed/i);
    expect(init.onerror?.(new Error("closed"))).toBe(1_200);
    expect(init.onerror?.(new Error("subsequent"))).toBe(500);
  });

  it("pauses retries while offline, reconnects with Last-Event-ID on online, and invokes onReconnected", () => {
    const harness = createHarness();
    const network = new EventTarget();
    let online = true;
    const states: string[] = [];
    let reconnectedCount = 0;

    const subscription = createRealtimeSubscription({
      startStream: harness.startStream,
      networkTarget: network,
      isOnline: () => online,
      handlers: {
        onConnectionStateChange: (state) => states.push(state),
        onReconnected: () => {
          reconnectedCount += 1;
        },
      },
    });

    expect(harness.calls).toHaveLength(1);
    harness.emit(
      REALTIME_EVENT_TYPES.CONNECTED,
      JSON.stringify({
        sessionId: "s-1",
        userId: "u-1",
        connectedAt: "2026-12-14T10:00:00.000Z",
      }),
      "42",
    );
    expect(reconnectedCount).toBe(0);

    // Go offline: active stream aborts immediately and connection state transitions to offline.
    online = false;
    network.dispatchEvent(new Event("offline"));
    expect(harness.calls[0]?.init.signal?.aborted).toBe(true);
    expect(states.at(-1)).toBe("offline");

    // Back online: opens a fresh stream carrying Last-Event-ID: 42 and notifies onReconnected.
    online = true;
    network.dispatchEvent(new Event("online"));
    expect(harness.calls).toHaveLength(2);
    expect(harness.calls[1]?.init.headers).toMatchObject({ "last-event-id": "42" });
    expect(harness.calls[1]?.init.headers).not.toHaveProperty("Last-Event-ID");

    harness.emit(
      REALTIME_EVENT_TYPES.CONNECTED,
      JSON.stringify({
        sessionId: "s-1",
        userId: "u-1",
        connectedAt: "2026-12-14T10:01:00.000Z",
      }),
      "45",
    );
    expect(reconnectedCount).toBe(1);
    expect(states.at(-1)).toBe("connected");

    // A rolling server.shutdown control frame (even with a non-numeric id) must preserve
    // the numeric replay cursor ("45") on reconnect.
    harness.emit(
      REALTIME_EVENT_TYPES.SERVER_SHUTDOWN,
      JSON.stringify({
        reason: "draining",
        retryAfterMs: 250,
        shuttingDownAt: "2026-12-14T10:02:00.000Z",
      }),
      "non-numeric-shutdown-uuid",
    );
    online = false;
    network.dispatchEvent(new Event("offline"));
    online = true;
    network.dispatchEvent(new Event("online"));
    expect(harness.calls).toHaveLength(3);
    expect(harness.calls[2]?.init.headers).toMatchObject({ "last-event-id": "45" });

    subscription.close();
  });
});
