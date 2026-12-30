import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../../lib/http/openapi";
import type { ApiRuntime } from "../../../lib/runtime/api";
import {
  queueJobListSchema,
  queueJobParamsSchema,
  queueJobQuerySchema,
  queueListSchema,
  queueParamsSchema,
  queuePauseSchema,
  retryQueueJobsSchema,
  retryResultSchema,
} from "./schema";

const list = createRoute({
  method: "get",
  path: "/api/monitor/queues",
  tags: ["Monitor"],
  summary: "Get queue metrics",
  description: "List queue counts and operations policies",
  responses: { 200: jsonResponse("Queues", queueListSchema), ...errorResponses(401, 403) },
});

const jobs = createRoute({
  method: "get",
  path: "/api/monitor/queues/{queueName}/jobs",
  tags: ["Monitor"],
  summary: "List queue jobs",
  description: "Inspect redacted jobs by queue status",
  request: { params: queueParamsSchema, query: queueJobQuerySchema },
  responses: {
    200: jsonResponse("Paginated jobs", queueJobListSchema),
    ...errorResponses(400, 401, 403),
  },
});

const retry = createRoute({
  method: "post",
  path: "/api/monitor/queues/{queueName}/jobs/{jobId}/retry",
  tags: ["Monitor"],
  summary: "Retry queue job",
  description: "Retry one failed job retained in Redis",
  request: { params: queueJobParamsSchema },
  responses: {
    200: jsonResponse("Job retried", retryResultSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const retryBatch = createRoute({
  method: "post",
  path: "/api/monitor/queues/{queueName}/jobs/retry-batch",
  tags: ["Monitor"],
  summary: "Batch retry queue jobs",
  description: "Retry up to 200 failed jobs by ID or filter",
  request: { params: queueParamsSchema, body: requiredJsonBody(retryQueueJobsSchema) },
  responses: {
    200: jsonResponse("Batch result", retryResultSchema),
    ...errorResponses(400, 401, 403, 409),
  },
});

const pause = createRoute({
  method: "post",
  path: "/api/monitor/queues/{queueName}/pause",
  tags: ["Monitor"],
  summary: "Pause queue",
  description: "Pause processing of new jobs",
  request: { params: queueParamsSchema },
  responses: {
    200: jsonResponse("Queue paused", queuePauseSchema),
    ...errorResponses(400, 401, 403, 409),
  },
});

const resume = createRoute({
  method: "post",
  path: "/api/monitor/queues/{queueName}/resume",
  tags: ["Monitor"],
  summary: "Resume queue",
  request: { params: queueParamsSchema },
  responses: {
    200: jsonResponse("Queue resumed", queuePauseSchema),
    ...errorResponses(400, 401, 403, 409),
  },
});

export const queueMonitorRouteContracts = [list, jobs, retry, retryBatch, pause, resume];

export function createQueueMonitorRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = runtime.queueMonitor;
  const read = runtime.protect({ permission: PERMISSIONS.MONITOR_QUEUE_LIST });
  const operate = (action: string) =>
    runtime.protect({
      permission: PERMISSIONS.MONITOR_QUEUE_OPERATE,
      rateTier: "sensitive",
      audit: { action, omitRequestBody: true },
    });

  router.openapi({ ...list, middleware: read }, async (c) => c.json(await service.list(), 200));
  router.openapi({ ...jobs, middleware: read }, async (c) =>
    c.json(await service.listJobs(c.req.valid("param").queueName, c.req.valid("query")), 200),
  );
  router.openapi({ ...retry, middleware: operate("monitor:queue:retry") }, async (c) => {
    const { queueName, jobId } = c.req.valid("param");
    return c.json(await service.retry(queueName, jobId), 200);
  });
  router.openapi({ ...retryBatch, middleware: operate("monitor:queue:retry-batch") }, async (c) =>
    c.json(await service.retryBatch(c.req.valid("param").queueName, c.req.valid("json")), 200),
  );
  router.openapi({ ...pause, middleware: operate("monitor:queue:pause") }, async (c) =>
    c.json(await service.setPaused(c.req.valid("param").queueName, true), 200),
  );
  router.openapi({ ...resume, middleware: operate("monitor:queue:resume") }, async (c) =>
    c.json(await service.setPaused(c.req.valid("param").queueName, false), 200),
  );
  return router;
}
