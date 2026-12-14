import { schema } from "@workspace/db";
import { REALTIME_EVENT_TYPES } from "@workspace/shared";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { type ApiTestHarness, createApiTestHarness, waitForCondition } from "../../support/harness";

describe("SSE server hardening (quotas, natural Session expiry, Last-Event-ID replay)", () => {
  let harness: ApiTestHarness;

  afterEach(async () => {
    await harness?.dispose();
  });

  it("enforces per-User and global concurrent SSE connection limits and releases slots on disconnect", async () => {
    harness = await createApiTestHarness({
      seed: true,
      sseLimits: {
        maxConnectionsPerUser: 2,
        maxGlobalConnections: 3,
      },
    });

    await harness.createUser({
      username: "sse_other",
      name: "SSE Other",
      email: "sse_other@example.test",
      password: "Password123!",
      deptId: harness.seeded!.rootDepartment.id,
    });

    const admin = await harness.signIn("admin", "Admin123!");
    const other = await harness.signIn("sse_other", "Password123!");

    const streamA1 = await admin.openSseStream();
    const streamA2 = await admin.openSseStream();
    try {
      await streamA1.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED);
      await streamA2.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED);

      // 3rd connection for the same User is rejected with 429 + Retry-After.
      const userLimitRes = await admin.request("/api/events/stream");
      expect(userLimitRes.status).toBe(429);
      expect(userLimitRes.headers.get("retry-after")).toBe("5");

      // Another User can open 1 connection up to global max (3).
      const streamB1 = await other.openSseStream();
      try {
        await streamB1.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED);

        // Global limit (3) rejects 4th connection even though User B only has 1 connection.
        const globalLimitRes = await other.request("/api/events/stream");
        expect(globalLimitRes.status).toBe(429);

        // Closing one of User A's streams releases the slot for User B.
        await streamA2.close();
        await waitForCondition(() => harness.eventHub.getActiveConnectionCount() === 2, 5_000);

        const streamB2 = await other.openSseStream();
        try {
          await streamB2.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED);
          expect(harness.eventHub.getActiveConnectionCount()).toBe(3);
        } finally {
          await streamB2.close();
        }
      } finally {
        await streamB1.close();
      }
    } finally {
      await streamA1.close();
      await streamA2.close();
    }

    await waitForCondition(() => harness.eventHub.getActiveConnectionCount() === 0, 5_000);
  });

  it("actively closes an open SSE stream when its Session naturally expires in PostgreSQL", async () => {
    harness = await createApiTestHarness({
      seed: true,
      sseSessionCheckIntervalMs: 80,
    });

    const admin = await harness.signIn("admin", "Admin123!");
    const stream = await admin.openSseStream();
    try {
      const connected = await stream.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED);
      expect(harness.eventHub.getActiveConnectionCount()).toBe(1);

      // Expire the Session directly in PostgreSQL without publishing any session.revoked event.
      await harness.db
        .update(schema.sysSessions)
        .set({ expiresAt: new Date(Date.now() - 1_000) })
        .where(eq(schema.sysSessions.id, connected.payload.sessionId));

      await waitForCondition(() => harness.eventHub.getActiveConnectionCount() === 0, 5_000);

      // Reconnecting with the expired cookie must now be rejected with 401.
      const reconnectRes = await admin.request("/api/events/stream");
      expect(reconnectRes.status).toBe(401);
    } finally {
      await stream.close();
    }
  });

  it("replays missed broadcast and user-scoped events via Last-Event-ID without leaking other Users' events", async () => {
    harness = await createApiTestHarness({ seed: true });

    const { id: otherUserId } = await harness.createUser({
      username: "sse_isolated",
      name: "Isolated User",
      email: "sse_isolated@example.test",
      password: "Password123!",
      deptId: harness.seeded!.rootDepartment.id,
    });

    const admin = await harness.signIn("admin", "Admin123!");
    const initialStream = await admin.openSseStream();
    const initialConnected = await initialStream.nextEvent(REALTIME_EVENT_TYPES.CONNECTED);
    const cursorId = initialConnected.id;
    expect(cursorId).toBeTruthy();
    await initialStream.close();
    await waitForCondition(() => harness.eventHub.getActiveConnectionCount() === 0, 5_000);

    // Publish 3 events while admin is disconnected: broadcast, admin-only, and other-user-only.
    await harness.eventHub.publishBroadcast({
      type: REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
      payload: {
        noticeId: 101,
        publicationNumber: 1,
        title: "断线期间公告",
        noticeType: "announcement",
        publishedAt: "2026-12-14T10:00:00.000Z",
      },
    });
    await harness.eventHub.publishToUser(otherUserId, {
      type: REALTIME_EVENT_TYPES.EXPORT_COMPLETED,
      payload: {
        jobId: "other-user-secret-export",
        fileName: "secret.xlsx",
        downloadUrl: "/api/exports/999/download-url",
        completedAt: "2026-12-14T10:00:01.000Z",
      },
    });
    await harness.eventHub.publishToUser(harness.seeded!.superAdminUserId, {
      type: REALTIME_EVENT_TYPES.EXPORT_COMPLETED,
      payload: {
        jobId: "admin-export-1",
        fileName: "users.xlsx",
        downloadUrl: "/api/exports/1/download-url",
        completedAt: "2026-12-14T10:00:02.000Z",
      },
    });

    const reconnected = await admin.openSseStream("/api/events/stream", {
      "Last-Event-ID": cursorId!,
    });
    try {
      await reconnected.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED);
      const replayedNotice = await reconnected.nextRealtimeEvent(
        REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
      );
      expect(replayedNotice.payload).toMatchObject({
        noticeId: 101,
        title: "断线期间公告",
      });

      const replayedExport = await reconnected.nextRealtimeEvent(
        REALTIME_EVENT_TYPES.EXPORT_COMPLETED,
      );
      expect(replayedExport.payload).toMatchObject({
        jobId: "admin-export-1",
        fileName: "users.xlsx",
      });
    } finally {
      await reconnected.close();
    }
  });
});
