import {
  PERMISSION_CATALOG,
  PERMISSIONS,
  parseRealtimeEnvelope,
  parseRealtimeEvent,
  REALTIME_EVENT_TYPES,
  SESSION_REVOKE_REASONS,
} from "@tenson/shared";
import { describe, expect, it } from "vitest";

describe("Spec 06-01 — Monitor Permission catalog & SSE realtime event contracts", () => {
  it("registers monitor directory and child permissions in PERMISSION_CATALOG with valid parent links", () => {
    const codeSet = new Set(PERMISSION_CATALOG.map((entry) => entry.code));
    for (const code of [
      PERMISSIONS.MONITOR,
      PERMISSIONS.MONITOR_ONLINE_LIST,
      PERMISSIONS.MONITOR_ONLINE_REVOKE,
      PERMISSIONS.MONITOR_CACHE_LIST,
      PERMISSIONS.MONITOR_CACHE_DELETE,
      PERMISSIONS.MONITOR_SERVER_VIEW,
    ]) {
      expect(codeSet.has(code), `missing ${code} in PERMISSION_CATALOG`).toBe(true);
    }

    for (const entry of PERMISSION_CATALOG) {
      if (entry.parentCode === null) continue;
      expect(codeSet.has(entry.parentCode), `invalid parent ${entry.parentCode}`).toBe(true);
    }
  });

  it("parses valid SSE frames and Pub/Sub envelopes for all standard event types", () => {
    const connected = parseRealtimeEvent(
      REALTIME_EVENT_TYPES.CONNECTED,
      JSON.stringify({
        sessionId: "sess-1",
        userId: "user-1",
        connectedAt: "2026-12-06T08:00:00.000Z",
      }),
    );
    expect(connected).toEqual({
      type: "connected",
      payload: {
        sessionId: "sess-1",
        userId: "user-1",
        connectedAt: "2026-12-06T08:00:00.000Z",
      },
    });

    const revoked = parseRealtimeEvent(
      REALTIME_EVENT_TYPES.SESSION_REVOKED,
      JSON.stringify({
        reason: SESSION_REVOKE_REASONS.USER_BANNED,
        messageKey: "sessionRevocation.banned",
        message: "您的用户已被停用",
        userId: "user-1",
        revokedAt: "2026-12-06T08:01:00.000Z",
      }),
    );
    expect(revoked?.type).toBe("session.revoked");

    const notice = parseRealtimeEnvelope(
      JSON.stringify({
        type: REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
        payload: {
          noticeId: 12,
          publicationNumber: 3,
          title: "系统升级通知",
          noticeType: "announcement",
          publishedAt: "2026-12-06T08:02:00.000Z",
        },
      }),
    );
    expect(notice).toEqual({
      type: "notice.published",
      payload: {
        noticeId: 12,
        publicationNumber: 3,
        title: "系统升级通知",
        noticeType: "announcement",
        publishedAt: "2026-12-06T08:02:00.000Z",
      },
    });

    const withdrawal = { noticeId: 12, publicationNumber: 3 };
    expect(parseRealtimeEvent("notice.revoked", JSON.stringify(withdrawal))).toEqual({
      type: "notice.revoked",
      payload: withdrawal,
    });

    const exported = parseRealtimeEvent(
      REALTIME_EVENT_TYPES.EXPORT_COMPLETED,
      JSON.stringify({
        jobId: "job-9",
        fileName: "users.xlsx",
        downloadUrl: "/api/files/job-9/download",
        completedAt: "2026-12-06T08:03:00.000Z",
      }),
    );
    expect(exported?.type).toBe("export.completed");

    const shutdown = parseRealtimeEvent(
      REALTIME_EVENT_TYPES.SERVER_SHUTDOWN,
      JSON.stringify({
        reason: "draining",
        retryAfterMs: 1_000,
        shuttingDownAt: "2026-12-08T08:00:00.000Z",
      }),
    );
    expect(shutdown).toEqual({
      type: REALTIME_EVENT_TYPES.SERVER_SHUTDOWN,
      payload: {
        reason: "draining",
        retryAfterMs: 1_000,
        shuttingDownAt: "2026-12-08T08:00:00.000Z",
      },
    });
  });

  it("rejects malformed JSON, unknown event types, and invalid payloads safely", () => {
    expect(parseRealtimeEvent("session.revoked", "{bad-json")).toBeNull();
    expect(parseRealtimeEvent("unknown.event", JSON.stringify({ foo: "bar" }))).toBeNull();
    expect(
      parseRealtimeEvent(
        REALTIME_EVENT_TYPES.SESSION_REVOKED,
        JSON.stringify({ reason: "bogus", message: "x", revokedAt: "2026-12-06T00:00:00Z" }),
      ),
    ).toBeNull();
    expect(
      parseRealtimeEvent(
        REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
        JSON.stringify({
          noticeId: 0,
          publicationNumber: 1,
          title: "bad",
          noticeType: "notice",
          publishedAt: "2026-12-06T00:00:00Z",
        }),
      ),
    ).toBeNull();
    for (const publicationNumber of [undefined, 0, -2, 1.5]) {
      const identity = { noticeId: 5, publicationNumber };
      expect(parseRealtimeEvent("notice.revoked", JSON.stringify(identity))).toBeNull();
      expect(
        parseRealtimeEnvelope(
          JSON.stringify({
            type: "notice.published",
            payload: {
              ...identity,
              title: "放假安排",
              noticeType: "notice",
              publishedAt: "2026-12-06T08:02:00.000Z",
            },
          }),
        ),
      ).toBeNull();
    }
    expect(parseRealtimeEnvelope(JSON.stringify({ type: 123 }))).toBeNull();
    // Reject unsafe downloadUrl schemes on export.completed
    expect(
      parseRealtimeEvent(
        REALTIME_EVENT_TYPES.EXPORT_COMPLETED,
        JSON.stringify({
          jobId: "j1",
          fileName: "x.xlsx",
          downloadUrl: "javascript:alert(1)",
          completedAt: "2026-12-06T00:00:00Z",
        }),
      ),
    ).toBeNull();
    expect(
      parseRealtimeEvent(
        REALTIME_EVENT_TYPES.EXPORT_COMPLETED,
        JSON.stringify({
          jobId: "j2",
          fileName: "x.xlsx",
          downloadUrl: "//evil.example/a.xlsx",
          completedAt: "2026-12-06T00:00:00Z",
        }),
      ),
    ).toBeNull();
  });
});

it("forwards a silent Notification through Pub/Sub and SSE without private message content", () => {
  const type = "notification.created";
  const payload = {
    notificationId: "n1",
    topicKey: "ops.webhook_health",
    severity: "warning",
    title: "Webhook health degraded",
    silent: true,
  };
  const envelope = parseRealtimeEnvelope(JSON.stringify({ type, payload }));
  expect(envelope).toEqual({ type, payload });
  expect(parseRealtimeEvent(type, JSON.stringify(payload))).toEqual({ type, payload });
  expect(parseRealtimeEvent(type, JSON.stringify({ ...payload, body: "private" }))).toBeNull();
});

it("distinguishes reading a single Notification from marking all as read across tabs", () => {
  const type = "notification.read";
  for (const payload of [
    { notificationId: "n1", all: false, unreadCount: 3 },
    { notificationId: null, all: true, unreadCount: 1 },
  ]) {
    expect(parseRealtimeEnvelope(JSON.stringify({ type, payload }))).toEqual({ type, payload });
    expect(parseRealtimeEvent(type, JSON.stringify(payload))).toEqual({ type, payload });
  }
  expect(
    parseRealtimeEvent(type, JSON.stringify({ notificationId: null, all: false, unreadCount: 1 })),
  ).toBeNull();
});
