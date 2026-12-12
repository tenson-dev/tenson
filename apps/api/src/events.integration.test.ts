import { readFileSync } from "node:fs";
import path from "node:path";

import { REALTIME_EVENT_TYPES, SESSION_REVOKE_REASONS } from "@workspace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRedisClient } from "./lib/redis";
import { noticeItemSchema, type NoticeItemDto } from "./modules/notices/schema";
import { type ApiTestHarness, createApiTestHarness, waitForCondition } from "./test-utils/harness";
import { openTestSseStream } from "./test-utils/sse";

describe("Spec 06-01 — Multi-replica Redis Pub/Sub SSE event stream & lifecycle", () => {
  let harness: ApiTestHarness;

  beforeAll(async () => {
    harness = await createApiTestHarness({
      seed: true,
      sseHeartbeatMs: 120,
    });
  }, 120_000);

  afterAll(async () => {
    await harness?.dispose();
  });

  it("rejects unauthenticated SSE connections with 401 and verifies proxy streaming config", async () => {
    const res = await harness.app.request("/api/events/stream");
    expect(res.status).toBe(401);

    const repoRoot = path.resolve(import.meta.dirname, "../../..");
    const caddyfile = readFileSync(path.join(repoRoot, "docker/caddy/Caddyfile.prod"), "utf8");
    expect(caddyfile).toContain("handle /api/events/stream*");
    expect(caddyfile).toContain("flush_interval -1");

    const viteConfig = readFileSync(path.join(repoRoot, "apps/admin/vite.config.ts"), "utf8");
    expect(viteConfig).toContain('"/api"');
  });

  it("broadcasts only committed Notice publications and withdrawals once to a reader", async () => {
    const admin = await harness.signIn("admin", "Admin123!");
    await harness.createUser({
      username: "event_reader",
      name: "Reader",
      email: "event_reader@example.test",
      password: "Password123!",
      deptId: harness.seeded!.rootDepartment.id,
    });
    const reader = await harness.signIn("event_reader", "Password123!");
    const stream = await reader.openSseStream();
    const draft = async (title: string) => {
      const response = await admin.json("/api/notices", "POST", {
        title,
        content: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: title }] }],
        },
      });
      expect(response.status).toBe(201);
      return noticeItemSchema.parse(await response.json());
    };
    const change = (notice: NoticeItemDto, action: "publish" | "revoke") =>
      `/api/notices/${notice.id}/${action}?expectedUpdatedAt=${encodeURIComponent(notice.updatedAt)}`;
    const submitTwice = async (notice: NoticeItemDto, action: "publish" | "revoke") => {
      const url = change(notice, action);
      const results = await Promise.all([admin.json(url, "POST"), admin.json(url, "POST")]);
      const saved = results.find((result) => result.ok);
      expect(saved).toBeDefined();
      return noticeItemSchema.parse(await saved!.json());
    };
    try {
      await stream.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED);
      const first = await draft("放假安排");
      expect((await reader.json(change(first, "publish"), "POST")).status).toBe(403);
      const published = await submitTwice(first, "publish");
      const withdrawn = await submitTwice(published, "revoke");
      expect((await admin.json(change(withdrawn, "publish"), "POST")).status).toBe(200);

      // A different Notice delimits the stream without relying on a quiet period or skipping duplicates.
      const other = await draft("其他通知");
      expect((await admin.json(change(other, "publish"), "POST")).status).toBe(200);
      const events = [];
      while (events.length < 4) {
        const { event, data } = await stream.nextChunk();
        if (event && data) events.push({ event, payload: JSON.parse(data) });
      }
      expect(events).toMatchObject([
        { event: "notice.published", payload: { noticeId: first.id, publicationNumber: 1 } },
        { event: "notice.revoked", payload: { noticeId: first.id, publicationNumber: 1 } },
        { event: "notice.published", payload: { noticeId: first.id, publicationNumber: 2 } },
        { event: "notice.published", payload: { noticeId: other.id, publicationNumber: 1 } },
      ]);
    } finally {
      await stream.close();
    }
  });

  it("delivers cross-replica Redis Pub/Sub events, Notice publish broadcasts, User ban revocations, heartbeats, and cleans up on abort", async () => {
    const adminSession = await harness.signIn("admin", "Admin123!");

    // Create a second operator User so we can verify targeted ban revocation push
    const createUserRes = await adminSession.json("/api/users", "POST", {
      username: "sse_target",
      name: "SSE Target",
      email: "sse-target@example.com",
      password: "Password123!",
      deptId: harness.seeded!.rootDepartment.id,
      roleIds: [],
    });
    expect(createUserRes.status).toBe(201);
    const targetUser = (await createUserRes.json()) as { id: string };
    const targetSession = await harness.signIn("sse_target", "Password123!");

    const adminStream = await adminSession.openSseStream();
    expect(adminStream.response.headers.get("content-type")).toContain("text/event-stream");
    expect(adminStream.response.headers.get("cache-control")).toContain("no-cache");
    expect(adminStream.response.headers.get("x-accel-buffering")).toBe("no");

    const openLocalizedStream = (locale: "en-US" | "ja-JP") =>
      openTestSseStream((path, init) =>
        targetSession.request(path, { ...init, headers: { "accept-language": locale } }),
      );
    let targetStream = await targetSession.openSseStream();
    let englishStream = await openLocalizedStream("en-US");
    let japaneseStream = await openLocalizedStream("ja-JP");

    const externalPublisher = createRedisClient(harness.redisUri);

    try {
      // 1. Both streams immediately receive connected handshake frames
      const parsedAdminConnected = await adminStream.nextRealtimeEvent(
        REALTIME_EVENT_TYPES.CONNECTED,
      );
      expect(parsedAdminConnected.type).toBe(REALTIME_EVENT_TYPES.CONNECTED);

      const parsedTargetConnected = await targetStream.nextRealtimeEvent(
        REALTIME_EVENT_TYPES.CONNECTED,
      );
      const targetSessionId = parsedTargetConnected.payload.sessionId;

      await englishStream.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED);
      await japaneseStream.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED);
      expect(harness.eventHub.getActiveConnectionCount()).toBe(4);
      expect(harness.eventHub.getSubscribedChannelCount()).toBe(5); // 1 broadcast + 2 user + 2 session

      // 2. Heartbeat comment frame arrives without closing the stream
      const heartbeatDeadline = Date.now() + 2_000;
      let sawHeartbeat = false;
      while (!sawHeartbeat && Date.now() < heartbeatDeadline) {
        const chunk = await adminStream.nextChunk(1_000);
        if (chunk.comment === "keep-alive") {
          sawHeartbeat = true;
        }
      }
      expect(sawHeartbeat).toBe(true);

      // 3. Cross-replica delivery via an independent Redis publisher client
      await externalPublisher.publish(
        harness.eventHub.channels.session(targetSessionId),
        JSON.stringify({
          type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
          payload: {
            reason: SESSION_REVOKE_REASONS.SESSION_REVOKED,
            messageKey: "sessionRevocation.forced",
            sessionId: targetSessionId,
            revokedAt: new Date().toISOString(),
          },
        }),
      );

      const replicaRevokedEvent = await targetStream.nextRealtimeEvent(
        REALTIME_EVENT_TYPES.SESSION_REVOKED,
      );
      expect(replicaRevokedEvent).toMatchObject({
        type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
        payload: {
          reason: SESSION_REVOKE_REASONS.SESSION_REVOKED,
          messageKey: "sessionRevocation.forced",
          message: "您的当前会话已被管理员强制下线，请重新登录",
          sessionId: targetSessionId,
        },
      });

      const englishRevocation = await englishStream.nextRealtimeEvent(
        REALTIME_EVENT_TYPES.SESSION_REVOKED,
      );
      const japaneseRevocation = await japaneseStream.nextRealtimeEvent(
        REALTIME_EVENT_TYPES.SESSION_REVOKED,
      );
      expect(englishRevocation.payload.message).toBe(
        "An administrator signed you out of this session. Please sign in again.",
      );
      expect(japaneseRevocation.payload.message).toBe(
        "管理者が現在のセッションを終了しました。もう一度ログインしてください。",
      );

      await Promise.all(
        [targetStream, englishStream, japaneseStream].map((stream) =>
          expect(stream.nextChunk()).rejects.toThrow("SSE stream ended unexpectedly"),
        ),
      );
      await waitForCondition(() => harness.eventHub.getActiveConnectionCount() === 1);
      // This independent publisher tested delivery only; PostgreSQL still admits the Session.
      targetStream = await targetSession.openSseStream();
      englishStream = await openLocalizedStream("en-US");
      japaneseStream = await openLocalizedStream("ja-JP");
      await Promise.all(
        [targetStream, englishStream, japaneseStream].map((stream) =>
          stream.nextRealtimeEvent(REALTIME_EVENT_TYPES.CONNECTED),
        ),
      );

      // 4. Business trigger: publishing a Notice broadcasts notice.published to connected SSE clients
      const createNoticeRes = await adminSession.json("/api/notices", "POST", {
        title: "SSE 实时公告测试",
        noticeType: "announcement",
        content: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "实时推送正文" }] }],
        },
      });
      expect(createNoticeRes.status).toBe(201);
      const createdNotice = (await createNoticeRes.json()) as { id: number; updatedAt: string };

      const publishRes = await adminSession.json(
        `/api/notices/${createdNotice.id}/publish?expectedUpdatedAt=${createdNotice.updatedAt}`,
        "POST",
      );
      expect(publishRes.status).toBe(200);

      const adminNoticeEvent = await adminStream.nextRealtimeEvent(
        REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
      );
      expect(adminNoticeEvent).toMatchObject({
        type: REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
        payload: {
          noticeId: createdNotice.id,
          publicationNumber: 1,
          title: "SSE 实时公告测试",
          noticeType: "announcement",
        },
      });

      const published = (await publishRes.json()) as { updatedAt: string };
      const revokeRes = await adminSession.json(
        `/api/notices/${createdNotice.id}/revoke?expectedUpdatedAt=${published.updatedAt}`,
        "POST",
      );
      expect(revokeRes.status).toBe(200);
      expect(await targetStream.nextRealtimeEvent(REALTIME_EVENT_TYPES.NOTICE_REVOKED)).toEqual({
        type: REALTIME_EVENT_TYPES.NOTICE_REVOKED,
        payload: { noticeId: createdNotice.id, publicationNumber: 1 },
      });

      // 5. Business trigger: banning a User pushes session.revoked to that User's SSE channel
      const banRes = await adminSession.json(`/api/users/${targetUser.id}/status`, "POST", {
        banned: true,
        banReason: "安全巡检停用",
      });
      expect(banRes.status).toBe(200);

      const banRevokedEvent = await targetStream.nextRealtimeEvent(
        REALTIME_EVENT_TYPES.SESSION_REVOKED,
      );
      expect(banRevokedEvent).toMatchObject({
        type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
        payload: {
          reason: SESSION_REVOKE_REASONS.USER_BANNED,
          userId: targetUser.id,
        },
      });
      const englishBan = await englishStream.nextRealtimeEvent(
        REALTIME_EVENT_TYPES.SESSION_REVOKED,
      );
      expect(englishBan.payload.message).toBe(
        "An administrator disabled your account (安全巡检停用) and ended this session.",
      );
    } finally {
      await externalPublisher.quit();
      await Promise.allSettled([
        adminStream.close(),
        targetStream.close(),
        englishStream.close(),
        japaneseStream.close(),
      ]);
    }

    // 6. Strict resource release: zero active connections and zero subscribed Redis channels left
    await waitForCondition(
      () =>
        harness.eventHub.getActiveConnectionCount() === 0 &&
        harness.eventHub.getSubscribedChannelCount() === 0,
    );
  });
});
