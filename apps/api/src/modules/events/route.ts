import { createRoute } from "@hono/zod-openapi";
import { type Database, schema } from "@tenson/db";
import { ERROR_CODES } from "@tenson/shared";
import { and, eq, isNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { streamSSE } from "hono/streaming";

import { DomainError } from "../../lib/errors";
import { getRequestPreferences } from "../../lib/http/i18n";
import { createOpenAPIApp, errorResponses } from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthContext } from "../../middlewares/auth";
import { activeSession } from "../sessions/service";

const operatorUsers = alias(schema.sysUsers, "sse_impersonating_operator");

async function isSessionStillActive(db: Database, sessionId: string): Promise<boolean> {
  const [row] = await db
    .select({
      id: schema.sysSessions.id,
      impersonatedBy: schema.sysSessions.impersonatedBy,
      userBanned: schema.sysUsers.banned,
      userDeletedAt: schema.sysUsers.deletedAt,
      operatorBanned: operatorUsers.banned,
      operatorDeletedAt: operatorUsers.deletedAt,
    })
    .from(schema.sysSessions)
    .innerJoin(schema.sysUsers, eq(schema.sysUsers.id, schema.sysSessions.userId))
    .leftJoin(operatorUsers, eq(operatorUsers.id, schema.sysSessions.impersonatedBy))
    .where(
      and(
        eq(schema.sysSessions.id, sessionId),
        activeSession(),
        eq(schema.sysUsers.banned, false),
        isNull(schema.sysUsers.deletedAt),
      ),
    )
    .limit(1);

  if (!row) return false;
  if (
    row.impersonatedBy !== null &&
    (row.operatorBanned !== false || row.operatorDeletedAt !== null)
  ) {
    return false;
  }
  return true;
}

const streamEventsRoute = createRoute({
  method: "get",
  path: "/api/events/stream",
  tags: ["Events"],
  summary: "Stream SSE events",
  description: "Subscribe to authenticated real-time Server-Sent Events (SSE) stream",
  responses: {
    200: {
      description:
        "Text/event-stream delivering connected, session.revoked, notice.published, notice.revoked, export.completed, import.progress, import.completed, and server.shutdown events",
    },
    ...errorResponses(401, 403, 429),
  },
});

export const eventsRouteContracts = [streamEventsRoute];

export function createEventsRoute(
  runtime: ApiRuntime,
  options?: { heartbeatMs?: number; sessionCheckIntervalMs?: number },
) {
  const router = createOpenAPIApp();

  router.openapi({ ...streamEventsRoute, middleware: runtime.protect() }, async (c) => {
    const authCtx = requireAuthContext(c);
    const acquired = await runtime.eventHub.acquireConnectionSlot(authCtx.userId);
    if (!acquired.ok) {
      c.header("Retry-After", "5");
      throw new DomainError(429, ERROR_CODES.RATE_LIMITED, "errors.sseConnectionLimit");
    }

    const lastEventId = c.req.header("last-event-id") ?? null;

    c.header("Cache-Control", "no-cache, no-transform");
    c.header("X-Accel-Buffering", "no");

    try {
      return streamSSE(c, (stream) =>
        runtime.eventHub.attachStream(stream, {
          userId: authCtx.userId,
          sessionId: authCtx.sessionId,
          canReceive: authCtx.impersonatedBy
            ? runtime.notifications.visibleDuringImpersonation
            : undefined,
          locale: getRequestPreferences(c).locale,
          signal: c.req.raw.signal,
          heartbeatMs: options?.heartbeatMs,
          sessionCheckIntervalMs: options?.sessionCheckIntervalMs,
          lastEventId,
          slot: acquired.slot,
          verifySessionActive: () => isSessionStillActive(runtime.db, authCtx.sessionId),
        }),
      );
    } catch (error) {
      await acquired.slot.release();
      throw error;
    }
  });

  return router;
}
