import { createBullBoard } from "@bull-board/api";
import { BullMQAdapter } from "@bull-board/api/bullMQAdapter";
import { HonoAdapter } from "@bull-board/hono";
import { serveStatic } from "@hono/node-server/serve-static";
import { ERROR_CODES } from "@workspace/shared";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";

import type { AppBindings } from "../../lib/openapi";
import type { ApiRuntime } from "../../lib/runtime";
import type { JobsModule } from "./index";

export const QUEUE_BOARD_BASE_PATH = "/api/monitor/queues" as const;

const requireSuperAdmin = createMiddleware<AppBindings>(async (c, next) => {
  const authz = c.get("authz");
  if (!authz) {
    return c.json(
      {
        code: ERROR_CODES.UNAUTHORIZED,
        message: "Unauthorized",
        requestId: c.get("requestId"),
      },
      401,
    );
  }
  if (!authz.isSuperAdmin) {
    return c.json(
      {
        code: ERROR_CODES.FORBIDDEN,
        message: "仅 Super Admin 可访问底层队列运维看板",
        requestId: c.get("requestId"),
      },
      403,
    );
  }
  await next();
  return undefined;
});

/**
 * Mounts `@bull-board/hono` under `/api/monitor/queues` (inheriting same-origin Vite & Caddy
 * `/api/*` proxy rules), guarded strictly by Session AuthN (`401`) + Super Admin check (`403`),
 * and live-wired to the shared `QueueRegistry` so Spec 08 Export Job queues surface automatically.
 */
export function createQueueBoardRoute(runtime: ApiRuntime, jobsModule: JobsModule) {
  const router = new Hono<AppBindings>();
  const serverAdapter = new HonoAdapter(serveStatic);
  serverAdapter.setBasePath(QUEUE_BOARD_BASE_PATH);

  const attachedQueueNames = new Set<string>();
  const initialAdapters = jobsModule.queueRegistry.list().map((queue) => {
    attachedQueueNames.add(queue.name);
    return new BullMQAdapter(queue);
  });

  const bullBoard = createBullBoard({
    queues: initialAdapters,
    serverAdapter,
    options: {
      uiConfig: {
        boardTitle: "TanStack Admin 队列看板",
      },
    },
  });

  jobsModule.queueRegistry.onRegister((queue) => {
    if (attachedQueueNames.has(queue.name)) return;
    attachedQueueNames.add(queue.name);
    bullBoard.addQueue(new BullMQAdapter(queue));
  });

  const guardChain = [...runtime.protect(), requireSuperAdmin];

  const ensureDefaultQueue = createMiddleware<AppBindings>(async (_c, next) => {
    // Lazily ensure the primary scheduled-jobs queue is registered on first authorized access
    // without ever opening Redis sockets during static OpenAPI schema export.
    jobsModule.scheduledJobsQueue.getQueue();
    await next();
  });

  router.use(QUEUE_BOARD_BASE_PATH, ...guardChain, ensureDefaultQueue);
  router.use(`${QUEUE_BOARD_BASE_PATH}/*`, ...guardChain, ensureDefaultQueue);
  router.route(QUEUE_BOARD_BASE_PATH, serverAdapter.registerPlugin());

  return router;
}
