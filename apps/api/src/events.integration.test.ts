import { readFileSync } from "node:fs";
import path from "node:path";

import {
  parseRealtimeEvent,
  REALTIME_EVENT_TYPES,
  SESSION_REVOKE_REASONS,
} from "@workspace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createRedisClient } from "./lib/redis";
import { type ApiTestHarness, createApiTestHarness } from "./test-utils/harness";

interface ParsedSseChunk {
  event?: string;
  data?: string;
  id?: string;
  comment?: string;
}

class SseStreamReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private buffer = "";

  constructor(body: ReadableStream<Uint8Array>) {
    this.reader = body.getReader();
  }

  async nextChunk(timeoutMs = 5_000): Promise<ParsedSseChunk> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const separatorIdx = this.buffer.indexOf("\n\n");
      if (separatorIdx !== -1) {
        const rawBlock = this.buffer.slice(0, separatorIdx);
        this.buffer = this.buffer.slice(separatorIdx + 2);
        const chunk: ParsedSseChunk = {};
        for (const rawLine of rawBlock.split("\n")) {
          const line = rawLine.replace(/\r$/, "");
          if (line.startsWith(":")) {
            chunk.comment = line.slice(1).trim();
          } else if (line.startsWith("event:")) {
            chunk.event = line.slice("event:".length).trim();
          } else if (line.startsWith("data:")) {
            const piece = line.slice("data:".length).trimStart();
            chunk.data = chunk.data ? `${chunk.data}\n${piece}` : piece;
          } else if (line.startsWith("id:")) {
            chunk.id = line.slice("id:".length).trim();
          }
        }
        return chunk;
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`Timed out waiting for SSE frame (buffer=${JSON.stringify(this.buffer)})`);
      }

      let timer: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([
        this.reader.read(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("Timed out reading SSE stream")), remaining);
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });

      if (result.done) {
        throw new Error("SSE stream ended unexpectedly");
      }
      this.buffer += this.decoder.decode(result.value, { stream: true });
    }
  }

  async nextEvent(expectedEventType: string, timeoutMs = 5_000): Promise<ParsedSseChunk> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        throw new Error(`Timed out waiting for SSE event "${expectedEventType}"`);
      }
      const chunk = await this.nextChunk(remaining);
      if (chunk.event === expectedEventType) {
        return chunk;
      }
    }
  }

  async cancel(): Promise<void> {
    await this.reader.cancel().catch(() => undefined);
  }
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  expect(predicate()).toBe(true);
}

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

    const adminAbort = new AbortController();
    const targetAbort = new AbortController();

    const adminStreamRes = await adminSession.request("/api/events/stream", {
      signal: adminAbort.signal,
    });
    expect(adminStreamRes.status).toBe(200);
    expect(adminStreamRes.headers.get("content-type")).toContain("text/event-stream");
    expect(adminStreamRes.headers.get("cache-control")).toContain("no-cache");
    expect(adminStreamRes.headers.get("x-accel-buffering")).toBe("no");

    const targetStreamRes = await targetSession.request("/api/events/stream", {
      signal: targetAbort.signal,
    });
    expect(targetStreamRes.status).toBe(200);

    const adminReader = new SseStreamReader(adminStreamRes.body!);
    const targetReader = new SseStreamReader(targetStreamRes.body!);

    const externalPublisher = createRedisClient(harness.redisUri);

    try {
      // 1. Both streams immediately receive connected handshake frames
      const adminConnected = await adminReader.nextEvent(REALTIME_EVENT_TYPES.CONNECTED);
      const parsedAdminConnected = parseRealtimeEvent(adminConnected.event!, adminConnected.data!);
      expect(parsedAdminConnected?.type).toBe(REALTIME_EVENT_TYPES.CONNECTED);

      const targetConnected = await targetReader.nextEvent(REALTIME_EVENT_TYPES.CONNECTED);
      const parsedTargetConnected = parseRealtimeEvent(
        targetConnected.event!,
        targetConnected.data!,
      );
      expect(parsedTargetConnected?.type).toBe(REALTIME_EVENT_TYPES.CONNECTED);
      const targetSessionId =
        parsedTargetConnected?.type === REALTIME_EVENT_TYPES.CONNECTED
          ? parsedTargetConnected.payload.sessionId
          : "";

      expect(harness.eventHub.getActiveConnectionCount()).toBe(2);
      expect(harness.eventHub.getSubscribedChannelCount()).toBe(5); // 1 broadcast + 2 user + 2 session

      // 2. Heartbeat comment frame arrives without closing the stream
      const heartbeatDeadline = Date.now() + 2_000;
      let sawHeartbeat = false;
      while (!sawHeartbeat && Date.now() < heartbeatDeadline) {
        const chunk = await adminReader.nextChunk(1_000);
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
            message: "Replica A 强退了当前会话",
            sessionId: targetSessionId,
            revokedAt: new Date().toISOString(),
          },
        }),
      );

      const replicaRevokedChunk = await targetReader.nextEvent(
        REALTIME_EVENT_TYPES.SESSION_REVOKED,
      );
      const replicaRevokedEvent = parseRealtimeEvent(
        replicaRevokedChunk.event!,
        replicaRevokedChunk.data!,
      );
      expect(replicaRevokedEvent).toMatchObject({
        type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
        payload: {
          reason: SESSION_REVOKE_REASONS.SESSION_REVOKED,
          message: "Replica A 强退了当前会话",
          sessionId: targetSessionId,
        },
      });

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
      const createdNotice = (await createNoticeRes.json()) as { id: number };

      const publishRes = await adminSession.json(
        `/api/notices/${createdNotice.id}/publish`,
        "POST",
      );
      expect(publishRes.status).toBe(200);

      const adminNoticeChunk = await adminReader.nextEvent(REALTIME_EVENT_TYPES.NOTICE_PUBLISHED);
      expect(parseRealtimeEvent(adminNoticeChunk.event!, adminNoticeChunk.data!)).toMatchObject({
        type: REALTIME_EVENT_TYPES.NOTICE_PUBLISHED,
        payload: {
          noticeId: createdNotice.id,
          title: "SSE 实时公告测试",
          noticeType: "announcement",
        },
      });

      // 5. Business trigger: banning a User pushes session.revoked to that User's SSE channel
      const banRes = await adminSession.json(`/api/users/${targetUser.id}/status`, "POST", {
        banned: true,
        banReason: "安全巡检停用",
      });
      expect(banRes.status).toBe(200);

      const banRevokedChunk = await targetReader.nextEvent(REALTIME_EVENT_TYPES.SESSION_REVOKED);
      expect(parseRealtimeEvent(banRevokedChunk.event!, banRevokedChunk.data!)).toMatchObject({
        type: REALTIME_EVENT_TYPES.SESSION_REVOKED,
        payload: {
          reason: SESSION_REVOKE_REASONS.USER_BANNED,
          userId: targetUser.id,
        },
      });
    } finally {
      await externalPublisher.quit();
      adminAbort.abort();
      targetAbort.abort();
      await Promise.allSettled([adminReader.cancel(), targetReader.cancel()]);
    }

    // 6. Strict resource release: zero active connections and zero subscribed Redis channels left
    await waitForCondition(
      () =>
        harness.eventHub.getActiveConnectionCount() === 0 &&
        harness.eventHub.getSubscribedChannelCount() === 0,
    );
  });
});
