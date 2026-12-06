import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@workspace/shared";

import { createOpenAPIApp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { setAuditDiff } from "../../middlewares/audit";
import { requireAuthContext } from "../../middlewares/auth";
import {
  createScheduledJobBodySchema,
  cronPreviewQuerySchema,
  cronPreviewResponseSchema,
  deleteScheduledJobResponseSchema,
  jobIdParamSchema,
  jobLogDetailSchema,
  jobLogIdParamSchema,
  listJobHandlersResponseSchema,
  listJobLogsQuerySchema,
  listJobLogsResponseSchema,
  listScheduledJobsQuerySchema,
  listScheduledJobsResponseSchema,
  scheduledJobItemSchema,
  toggleScheduledJobStatusBodySchema,
  triggerJobRunResponseSchema,
  updateScheduledJobBodySchema,
} from "./schema";
import type { ScheduledJobService } from "./service";

export function createJobsRoute(runtime: ApiRuntime, service: ScheduledJobService) {
  const router = createOpenAPIApp();

  const listHandlersRoute = createRoute({
    method: "get",
    path: "/api/monitor/jobs/handlers",
    tags: ["Monitor"],
    summary: "List allowlisted Scheduled Job handlers and payload schemas",
    middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_JOB_LIST }),
    responses: {
      200: {
        description: "Allowlisted Scheduled Job handlers",
        content: { "application/json": { schema: listJobHandlersResponseSchema } },
      },
      ...errorResponses(401, 403),
    },
  });

  const previewCronRoute = createRoute({
    method: "get",
    path: "/api/monitor/jobs/cron-preview",
    tags: ["Monitor"],
    summary: "Validate a Cron expression and preview upcoming trigger times (UTC)",
    middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_JOB_LIST }),
    request: { query: cronPreviewQuerySchema },
    responses: {
      200: {
        description: "Cron validation and upcoming schedule preview",
        content: { "application/json": { schema: cronPreviewResponseSchema } },
      },
      ...errorResponses(400, 401, 403),
    },
  });

  const listJobsRoute = createRoute({
    method: "get",
    path: "/api/monitor/jobs",
    tags: ["Monitor"],
    summary: "List Scheduled Jobs with pagination, filtering, and next trigger times",
    middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_JOB_LIST }),
    request: { query: listScheduledJobsQuerySchema },
    responses: {
      200: {
        description: "Paginated Scheduled Jobs",
        content: { "application/json": { schema: listScheduledJobsResponseSchema } },
      },
      ...errorResponses(401, 403),
    },
  });

  const createJobRoute = createRoute({
    method: "post",
    path: "/api/monitor/jobs",
    tags: ["Monitor"],
    summary: "Create a Scheduled Job and sync it to BullMQ Job Scheduler",
    middleware: runtime.protect({
      permission: PERMISSIONS.MONITOR_JOB_CREATE,
      audit: "monitor:job:create",
    }),
    request: {
      body: {
        required: true,
        content: { "application/json": { schema: createScheduledJobBodySchema } },
      },
    },
    responses: {
      201: {
        description: "Created Scheduled Job",
        content: { "application/json": { schema: scheduledJobItemSchema } },
      },
      ...errorResponses(400, 401, 403, 409),
    },
  });

  const updateJobRoute = createRoute({
    method: "patch",
    path: "/api/monitor/jobs/{id}",
    tags: ["Monitor"],
    summary: "Update a Scheduled Job and sync changes to BullMQ Job Scheduler",
    middleware: runtime.protect({
      permission: PERMISSIONS.MONITOR_JOB_UPDATE,
      audit: "monitor:job:update",
    }),
    request: {
      params: jobIdParamSchema,
      body: {
        required: true,
        content: { "application/json": { schema: updateScheduledJobBodySchema } },
      },
    },
    responses: {
      200: {
        description: "Updated Scheduled Job",
        content: { "application/json": { schema: scheduledJobItemSchema } },
      },
      ...errorResponses(400, 401, 403, 404, 409),
    },
  });

  const toggleJobStatusRoute = createRoute({
    method: "patch",
    path: "/api/monitor/jobs/{id}/status",
    tags: ["Monitor"],
    summary: "Pause or resume a Scheduled Job and sync BullMQ Job Scheduler immediately",
    middleware: runtime.protect({
      permission: PERMISSIONS.MONITOR_JOB_UPDATE,
      audit: "monitor:job:status",
    }),
    request: {
      params: jobIdParamSchema,
      body: {
        required: true,
        content: { "application/json": { schema: toggleScheduledJobStatusBodySchema } },
      },
    },
    responses: {
      200: {
        description: "Updated Scheduled Job status",
        content: { "application/json": { schema: scheduledJobItemSchema } },
      },
      ...errorResponses(400, 401, 403, 404),
    },
  });

  const deleteJobRoute = createRoute({
    method: "delete",
    path: "/api/monitor/jobs/{id}",
    tags: ["Monitor"],
    summary: "Delete a Scheduled Job and remove it from BullMQ Job Scheduler",
    middleware: runtime.protect({
      permission: PERMISSIONS.MONITOR_JOB_DELETE,
      rateTier: "sensitive",
      audit: "monitor:job:delete",
    }),
    request: { params: jobIdParamSchema },
    responses: {
      200: {
        description: "Deleted Scheduled Job",
        content: { "application/json": { schema: deleteScheduledJobResponseSchema } },
      },
      ...errorResponses(401, 403, 404),
    },
  });

  const runJobNowRoute = createRoute({
    method: "post",
    path: "/api/monitor/jobs/{id}/run",
    tags: ["Monitor"],
    summary: "Enqueue an immediate one-off MANUAL execution of a Scheduled Job",
    middleware: runtime.protect({
      permission: PERMISSIONS.MONITOR_JOB_RUN,
      rateTier: "sensitive",
      audit: "monitor:job:run",
    }),
    request: { params: jobIdParamSchema },
    responses: {
      202: {
        description: "Manual execution job enqueued",
        content: { "application/json": { schema: triggerJobRunResponseSchema } },
      },
      ...errorResponses(400, 401, 403, 404),
    },
  });

  const listJobLogsRoute = createRoute({
    method: "get",
    path: "/api/monitor/job-logs",
    tags: ["Monitor"],
    summary: "Paginated query of Scheduled Job execution logs",
    middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_JOB_LOG_LIST }),
    request: { query: listJobLogsQuerySchema },
    responses: {
      200: {
        description: "Paginated Scheduled Job execution logs",
        content: { "application/json": { schema: listJobLogsResponseSchema } },
      },
      ...errorResponses(400, 401, 403),
    },
  });

  const getJobLogDetailRoute = createRoute({
    method: "get",
    path: "/api/monitor/job-logs/{id}",
    tags: ["Monitor"],
    summary: "Read a single Scheduled Job execution log including full error stack",
    middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_JOB_LOG_LIST }),
    request: { params: jobLogIdParamSchema },
    responses: {
      200: {
        description: "Scheduled Job execution log detail",
        content: { "application/json": { schema: jobLogDetailSchema } },
      },
      ...errorResponses(401, 403, 404),
    },
  });

  router.openapi(listHandlersRoute, (c) => {
    return c.json(service.listHandlers(), 200);
  });

  router.openapi(previewCronRoute, (c) => {
    const query = c.req.valid("query");
    return c.json(service.previewCron(query.expression, query.count), 200);
  });

  router.openapi(listJobsRoute, async (c) => {
    const query = c.req.valid("query");
    return c.json(await service.listJobs(query), 200);
  });

  router.openapi(createJobRoute, async (c) => {
    const auth = requireAuthContext(c);
    const body = c.req.valid("json");
    const created = await service.createJob(body, auth.userId, (diff) => setAuditDiff(c, diff));
    return c.json(created, 201);
  });

  router.openapi(updateJobRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const updated = await service.updateJob(id, body, (diff) => setAuditDiff(c, diff));
    return c.json(updated, 200);
  });

  router.openapi(toggleJobStatusRoute, async (c) => {
    const { id } = c.req.valid("param");
    const { status } = c.req.valid("json");
    const updated = await service.setJobStatus(id, status, (diff) => setAuditDiff(c, diff));
    return c.json(updated, 200);
  });

  router.openapi(deleteJobRoute, async (c) => {
    const { id } = c.req.valid("param");
    const result = await service.deleteJob(id, (diff) => setAuditDiff(c, diff));
    return c.json(result, 200);
  });

  router.openapi(runJobNowRoute, async (c) => {
    const { id } = c.req.valid("param");
    const result = await service.triggerManualRun(id, (diff) => setAuditDiff(c, diff));
    return c.json(result, 202);
  });

  router.openapi(listJobLogsRoute, async (c) => {
    const query = c.req.valid("query");
    return c.json(await service.listJobLogs(query), 200);
  });

  router.openapi(getJobLogDetailRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await service.getJobLogById(id), 200);
  });

  return router;
}
