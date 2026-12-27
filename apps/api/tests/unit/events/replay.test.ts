import { EventEmitter } from "node:events";

import { REALTIME_EVENT_TYPES } from "@tenson/shared";
import type { SSEStreamingApi } from "hono/streaming";
import type { Redis } from "ioredis";
import { expect, it, vi } from "vitest";

import { createRealtimeEventHub } from "../../../src/modules/events/hub";

it("delivers replay before overlapping live events and releases the subscription on abort", async () => {
  const subscriber = Object.assign(new EventEmitter(), {
    subscribe: vi.fn(async () => {}),
    unsubscribe: vi.fn(async () => {}),
    quit: vi.fn(async () => {}),
  });
  const wire = (eventId: string) =>
    JSON.stringify({
      eventId,
      type: REALTIME_EVENT_TYPES.NOTICE_REVOKED,
      payload: { noticeId: Number(eventId), publicationNumber: 1 },
    });
  const redis = {
    duplicate: () => subscriber,
    async get() {
      // A publication can reach the subscriber while the replay snapshot is being read.
      subscriber.emit("message", "sse:user:u", wire("3"));
      subscriber.emit("message", "sse:user:u", wire("4"));
      return "4";
    },
    async zrangebyscore(key: string) {
      if (key.endsWith("broadcast")) return [wire("3")];
      if (key.endsWith("user:u")) return [wire("2"), wire("3")];
      return [];
    },
  };
  const hub = createRealtimeEventHub({ redis: redis as unknown as Redis });
  const controller = new AbortController();
  const slot = { renew: vi.fn(async () => {}), release: vi.fn(async () => {}) };
  const ids: (string | undefined)[] = [];
  const stream = {
    onAbort() {},
    async writeSSE({ id }: { id?: string }) {
      ids.push(id);
      if (id === "4") controller.abort();
    },
  };
  try {
    await hub.attachStream(stream as unknown as SSEStreamingApi, {
      userId: "u",
      sessionId: "s",
      locale: "zh-CN",
      lastEventId: "1",
      signal: controller.signal,
      slot,
    });
    expect(ids).toEqual(["1", "2", "3", "4"]);
    expect(hub.getSubscribedChannelCount()).toBe(0);
    expect(subscriber.unsubscribe).toHaveBeenCalledOnce();
    expect(slot.release).toHaveBeenCalledOnce();
  } finally {
    await hub.close();
  }
  expect(subscriber.quit).toHaveBeenCalledOnce();
});
