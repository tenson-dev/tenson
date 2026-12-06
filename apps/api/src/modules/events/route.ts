import { randomUUID } from "node:crypto";

import { createRoute } from "@hono/zod-openapi";
import { REALTIME_EVENT_TYPES, type RealtimeEvent } from "@workspace/shared";
import { streamSSE } from "hono/streaming";

import { createOpenAPIApp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { requireAuthContext } from "../../middlewares/auth";

const DEFAULT_SSE_HEARTBEAT_MS = 25_000;

export function createEventsRoute(runtime: ApiRuntime, options?: { heartbeatMs?: number }) {
  const router = createOpenAPIApp();
  const heartbeatMs = options?.heartbeatMs ?? DEFAULT_SSE_HEARTBEAT_MS;

  const streamEventsRoute = createRoute({
    method: "get",
    path: "/api/events/stream",
    tags: ["Events"],
    summary: "Subscribe to authenticated real-time Server-Sent Events (SSE) stream",
    middleware: runtime.protect(),
    responses: {
      200: {
        description:
          "Text/event-stream delivering session.revoked, notice.published, and export.completed events",
      },
      ...errorResponses(401, 403),
    },
  });

  router.openapi(streamEventsRoute, (c) => {
    const authCtx = requireAuthContext(c);

    c.header("Cache-Control", "no-cache, no-transform");
    c.header("X-Accel-Buffering", "no");

    return streamSSE(c, async (stream) => {
      if (c.req.raw.signal.aborted) {
        return;
      }

      let resolveClosed!: () => void;
      const closedPromise = new Promise<void>((resolve) => {
        resolveClosed = resolve;
      });

      let closing = false;
      let writeChain = Promise.resolve();
      let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
      let unsubscribe: (() => Promise<void>) | null = null;
      let unregisterConnection: (() => void) | null = null;

      const onSignalAbort = () => {
        void cleanup();
      };

      const cleanup = async () => {
        if (closing) return;
        closing = true;

        c.req.raw.signal.removeEventListener("abort", onSignalAbort);
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }

        const unregister = unregisterConnection;
        unregisterConnection = null;
        unregister?.();

        const unsub = unsubscribe;
        unsubscribe = null;
        if (unsub) {
          await unsub().catch(() => undefined);
        }

        resolveClosed();
      };

      const enqueueWrite = (task: () => Promise<void>) => {
        if (closing) return;
        writeChain = writeChain
          .then(async () => {
            if (closing) return;
            await task();
          })
          .catch(() => {
            void cleanup();
          });
      };

      const handleEvent = (event: RealtimeEvent) => {
        enqueueWrite(async () => {
          await stream.writeSSE({
            id: randomUUID(),
            event: event.type,
            data: JSON.stringify(event.payload),
          });
        });
      };

      stream.onAbort(() => {
        void cleanup();
      });
      c.req.raw.signal.addEventListener("abort", onSignalAbort, { once: true });

      unregisterConnection = runtime.eventHub.registerConnection(async () => {
        await cleanup();
        await stream.close().catch(() => undefined);
      });

      try {
        const { channels } = runtime.eventHub;
        const unsub = await runtime.eventHub.subscribe(
          [channels.broadcast, channels.user(authCtx.userId), channels.session(authCtx.sessionId)],
          handleEvent,
        );

        if (closing) {
          await unsub().catch(() => undefined);
          return;
        }
        unsubscribe = unsub;

        enqueueWrite(async () => {
          await stream.writeSSE({
            id: randomUUID(),
            event: REALTIME_EVENT_TYPES.CONNECTED,
            data: JSON.stringify({
              sessionId: authCtx.sessionId,
              userId: authCtx.userId,
              connectedAt: new Date().toISOString(),
            }),
          });
        });

        heartbeatTimer = setInterval(() => {
          enqueueWrite(async () => {
            await stream.write(": keep-alive\n\n");
          });
        }, heartbeatMs);
        heartbeatTimer.unref?.();

        await closedPromise;
        await writeChain.catch(() => undefined);
      } finally {
        await cleanup();
      }
    });
  });

  return router;
}
