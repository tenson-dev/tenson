import { createRoute } from "@hono/zod-openapi";
import { streamSSE } from "hono/streaming";

import { getRequestPreferences } from "../../lib/i18n";
import { errorResponses, createOpenAPIApp } from "../../lib/openapi";
import type { ApiRuntime } from "../../lib/runtime";
import { requireAuthContext } from "../../middlewares/auth";

const streamEventsRoute = createRoute({
  method: "get",
  path: "/api/events/stream",
  tags: ["Events"],
  summary: "Subscribe to authenticated real-time Server-Sent Events (SSE) stream",
  responses: {
    200: {
      description:
        "Text/event-stream delivering connected, session.revoked, notice.published, notice.revoked, export.completed, and server.shutdown events",
    },
    ...errorResponses(401, 403),
  },
});

export const eventsRouteContracts = [streamEventsRoute];

export function createEventsRoute(runtime: ApiRuntime, options?: { heartbeatMs?: number }) {
  const router = createOpenAPIApp();

  router.openapi({ ...streamEventsRoute, middleware: runtime.protect() }, (c) => {
    const authCtx = requireAuthContext(c);

    c.header("Cache-Control", "no-cache, no-transform");
    c.header("X-Accel-Buffering", "no");

    return streamSSE(c, (stream) =>
      runtime.eventHub.attachStream(stream, {
        userId: authCtx.userId,
        sessionId: authCtx.sessionId,
        locale: getRequestPreferences(c).locale,
        signal: c.req.raw.signal,
        heartbeatMs: options?.heartbeatMs,
      }),
    );
  });

  return router;
}
