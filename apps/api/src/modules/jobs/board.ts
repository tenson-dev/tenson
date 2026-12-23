import { createBullBoard } from "@bull-board/api";
import { BullMQAdapter } from "@bull-board/api/bullMQAdapter";
import { HonoAdapter } from "@bull-board/hono";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Queue } from "bullmq";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";

import type { AppBindings } from "../../lib/openapi";
import type { ApiRuntime } from "../../lib/runtime";

export const QUEUE_BOARD_BASE_PATH = "/api/monitor/queues" as const;

/**
 * Mounts `@bull-board/hono` under `/api/monitor/queues` (inheriting same-origin Vite & Caddy
 * `/api/*` proxy rules), guarded strictly by Session AuthN (`401`) + canonical Super Admin check
 * (`403`, before Idempotency) + mutation-only Audit Log, and live-wired to the shared
 * `QueueRegistry` so Spec 08 Export Job queues surface automatically.
 */
export function createQueueBoardRoute(runtime: ApiRuntime) {
  const { jobsModule } = runtime;
  const router = new Hono<AppBindings>();
  const serverAdapter = new HonoAdapter(serveStatic);
  serverAdapter.setBasePath(QUEUE_BOARD_BASE_PATH);

  const attachedQueues = new Map<string, Queue>();
  const initialAdapters = jobsModule.queueRegistry.list().map((queue) => {
    attachedQueues.set(queue.name, queue);
    return new BullMQAdapter(queue);
  });

  const bullBoard = createBullBoard({
    queues: initialAdapters,
    serverAdapter,
    options: {
      uiConfig: {
        boardTitle: "Tenson Queues",
      },
    },
  });

  jobsModule.queueRegistry.onRegister((queue) => {
    if (attachedQueues.get(queue.name) === queue) return;
    attachedQueues.set(queue.name, queue);
    bullBoard.addQueue(new BullMQAdapter(queue));
  });

  const guardChain = runtime.protect({
    superAdminOnly: true,
    audit: { action: "monitor:queue:mutate", mutationsOnly: true },
  });

  const ensureDefaultQueue = createMiddleware<AppBindings>(async (_c, next) => {
    // A standalone HTTP process may not have produced any jobs yet. Register the queues
    // on authorized access so static OpenAPI export never opens a Redis connection.
    jobsModule.scheduledJobsQueue.getQueue();
    runtime.exportsModule.queue.getQueue();
    runtime.agentAutomations?.getQueue();
    await next();
  });

  const boardApp = serverAdapter.registerPlugin();

  // In Hono v4, `/*` matches both `/api/monitor/queues` and all nested subpaths once.
  router.use(`${QUEUE_BOARD_BASE_PATH}/*`, ...guardChain, ensureDefaultQueue);

  // Hono defaults to `strict: true`, whereas `@bull-board/ui` emits `<base href="/api/monitor/queues/" />`.
  // Delegate trailing-slash root requests via `c.newResponse(...)` so upstream headers (RateLimit,
  // X-Request-Id, CSP) are preserved without triggering a redirect loop.
  router.get(`${QUEUE_BOARD_BASE_PATH}/`, async (c) => {
    const url = new URL(c.req.url);
    url.pathname = "/";
    const res = await boardApp.fetch(new Request(url, c.req.raw));
    return c.newResponse(res.body, res);
  });

  router.route(QUEUE_BOARD_BASE_PATH, boardApp);

  return router;
}
