import type { FetchEventSourceInit } from "@microsoft/fetch-event-source";
import { REALTIME_EVENT_TYPES, SESSION_REVOKE_REASONS } from "@workspace/shared";
import { describe, expect, it } from "vitest";

import { createRealtimeSubscription } from "./realtime";

function createHarness() {
  let capturedInit: FetchEventSourceInit | undefined;

  const startStream = async (_url: string, init: FetchEventSourceInit) => {
    capturedInit = init;
  };

  return {
    startStream,
    getInit: () => {
      if (!capturedInit) {
        throw new Error("Expected startStream to be invoked");
      }
      return capturedInit;
    },
    emit(event: string, data: string) {
      capturedInit?.onmessage?.({ id: "", event, data });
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
        onNoticePublished: (payload) => notices.push(`${payload.noticeId}:${payload.title}`),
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

    expect(notices).toEqual(["7:维护公告"]);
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

  it("applies bounded exponential backoff on transient failures and resets after healthy open", async () => {
    const harness = createHarness();

    createRealtimeSubscription({
      startStream: harness.startStream,
      baseRetryDelayMs: 500,
      maxRetryDelayMs: 1_500,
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
  });
});
