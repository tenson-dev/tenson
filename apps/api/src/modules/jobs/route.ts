import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import { localizeError } from "../../lib/errors";
import { getRequestPreferences } from "../../lib/i18n";
import {
  errorResponses,
  createOpenAPIApp,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/openapi";
import type { ApiRuntime } from "../../lib/runtime";
import { requireAuthzContext } from "../../middlewares/auth";
import { agentJobOptions } from "./agent-access";
import {
  agentJobOptionsSchema,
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
  scheduledJobOptionsResponseSchema,
  toggleScheduledJobStatusBodySchema,
  triggerJobRunResponseSchema,
  updateScheduledJobBodySchema,
} from "./schema";
const listHandlersRoute = createRoute({
  method: "get",
  path: "/api/monitor/jobs/handlers",
  tags: ["Monitor"],
  summary: "List allowlisted Scheduled Job handlers and payload schemas",
  responses: {
    200: jsonResponse("Allowlisted Scheduled Job handlers", listJobHandlersResponseSchema),
    ...errorResponses(401, 403),
  },
});

const previewCronRoute = createRoute({
  method: "get",
  path: "/api/monitor/jobs/cron-preview",
  tags: ["Monitor"],
  summary: "Validate a Cron expression and preview upcoming trigger times (UTC)",
  request: { query: cronPreviewQuerySchema },
  responses: {
    200: jsonResponse("Cron validation and upcoming schedule preview", cronPreviewResponseSchema),
    ...errorResponses(400, 401, 403),
  },
});

const listScheduledJobOptionsRoute = createRoute({
  method: "get",
  path: "/api/monitor/jobs/options",
  tags: ["Monitor"],
  summary: "List Scheduled Job options without pagination",
  responses: {
    200: jsonResponse("Selectable items", scheduledJobOptionsResponseSchema),
    ...errorResponses(401, 403),
  },
});

const agentOptionsRoute = createRoute({
  method: "get",
  path: "/api/monitor/jobs/agent-options",
  tags: ["Monitor"],
  summary: "List accessible Agent Definitions, Service Accounts and recipients",
  responses: {
    200: jsonResponse("Agent job options", agentJobOptionsSchema),
    ...errorResponses(401, 403),
  },
});

const listJobsRoute = createRoute({
  method: "get",
  path: "/api/monitor/jobs",
  tags: ["Monitor"],
  summary: "List Scheduled Jobs with pagination, filtering, and next trigger times",
  request: { query: listScheduledJobsQuerySchema },
  responses: {
    200: jsonResponse("Paginated Scheduled Jobs", listScheduledJobsResponseSchema),
    ...errorResponses(401, 403),
  },
});

const createJobRoute = createRoute({
  method: "post",
  path: "/api/monitor/jobs",
  tags: ["Monitor"],
  summary: "Create a Scheduled Job and sync it to BullMQ Job Scheduler",
  request: {
    body: requiredJsonBody(createScheduledJobBodySchema),
  },
  responses: {
    201: jsonResponse("Created Scheduled Job", scheduledJobItemSchema),
    ...errorResponses(400, 401, 403, 409),
  },
});

const updateJobRoute = createRoute({
  method: "patch",
  path: "/api/monitor/jobs/{id}",
  tags: ["Monitor"],
  summary: "Update a Scheduled Job and sync changes to BullMQ Job Scheduler",
  request: {
    params: jobIdParamSchema,
    body: requiredJsonBody(updateScheduledJobBodySchema),
  },
  responses: {
    200: jsonResponse("Updated Scheduled Job", scheduledJobItemSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const replaceJobRoute = createRoute({
  ...updateJobRoute,
  method: "put",
  request: { params: jobIdParamSchema, body: requiredJsonBody(createScheduledJobBodySchema) },
});

const toggleJobStatusRoute = createRoute({
  method: "patch",
  path: "/api/monitor/jobs/{id}/status",
  tags: ["Monitor"],
  summary: "Pause or resume a Scheduled Job and sync BullMQ Job Scheduler immediately",
  request: {
    params: jobIdParamSchema,
    body: requiredJsonBody(toggleScheduledJobStatusBodySchema),
  },
  responses: {
    200: jsonResponse("Updated Scheduled Job status", scheduledJobItemSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const deleteJobRoute = createRoute({
  method: "delete",
  path: "/api/monitor/jobs/{id}",
  tags: ["Monitor"],
  summary: "Delete a Scheduled Job and remove it from BullMQ Job Scheduler",
  request: { params: jobIdParamSchema },
  responses: {
    200: jsonResponse("Deleted Scheduled Job", deleteScheduledJobResponseSchema),
    ...errorResponses(401, 403, 404),
  },
});

const runJobNowRoute = createRoute({
  method: "post",
  path: "/api/monitor/jobs/{id}/run",
  tags: ["Monitor"],
  summary: "Enqueue an immediate one-off MANUAL execution of a Scheduled Job",
  request: { params: jobIdParamSchema },
  responses: {
    202: jsonResponse("Manual execution job enqueued", triggerJobRunResponseSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const listJobLogsRoute = createRoute({
  method: "get",
  path: "/api/monitor/job-logs",
  tags: ["Monitor"],
  summary: "Paginated query of Scheduled Job execution logs",
  request: { query: listJobLogsQuerySchema },
  responses: {
    200: jsonResponse("Paginated Scheduled Job execution logs", listJobLogsResponseSchema),
    ...errorResponses(400, 401, 403),
  },
});

const getJobLogDetailRoute = createRoute({
  method: "get",
  path: "/api/monitor/job-logs/{id}",
  tags: ["Monitor"],
  summary: "Read a single Scheduled Job execution log including full error stack",
  request: { params: jobLogIdParamSchema },
  responses: {
    200: jsonResponse("Scheduled Job execution log detail", jobLogDetailSchema),
    ...errorResponses(401, 403, 404),
  },
});

export const jobsRouteContracts = [
  listHandlersRoute,
  previewCronRoute,
  listScheduledJobOptionsRoute,
  agentOptionsRoute,
  replaceJobRoute,
  listJobsRoute,
  createJobRoute,
  updateJobRoute,
  toggleJobStatusRoute,
  deleteJobRoute,
  runJobNowRoute,
  listJobLogsRoute,
  getJobLogDetailRoute,
];

export function createJobsRoute(runtime: ApiRuntime) {
  const service = runtime.jobsModule.service;
  const router = createOpenAPIApp();

  router.openapi(
    {
      ...listHandlersRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_JOB_LIST }),
    },
    (c) => {
      return c.json(service.listHandlers(getRequestPreferences(c).locale), 200);
    },
  );

  router.openapi(
    {
      ...previewCronRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_JOB_LIST }),
    },
    (c) => {
      const query = c.req.valid("query");
      const preview = service.previewCron(query.expression, query.count);
      const error = preview.error
        ? localizeError(getRequestPreferences(c).locale, preview.error)
        : null;
      return c.json({ ...preview, error }, 200);
    },
  );

  router.openapi(
    {
      ...listScheduledJobOptionsRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_JOB_LIST }),
    },
    async (c) => c.json(await service.listOptions(), 200),
  );

  router.openapi(
    {
      ...agentOptionsRoute,
      middleware: runtime.protect({
        permission: [PERMISSIONS.MONITOR_JOB_CREATE, PERMISSIONS.MONITOR_JOB_UPDATE],
        mode: "ANY",
        blockImpersonation: true,
      }),
    },
    async (c) => c.json(await agentJobOptions(runtime.db, requireAuthzContext(c)), 200),
  );

  router.openapi(
    { ...listJobsRoute, middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_JOB_LIST }) },
    async (c) => {
      const query = c.req.valid("query");
      return c.json(await service.listJobs(query, getRequestPreferences(c).locale), 200);
    },
  );

  router.openapi(
    {
      ...createJobRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.MONITOR_JOB_CREATE,
        blockImpersonation: true,
        audit: { action: "monitor:job:create", failClosedRequestFields: ["payload"] },
      }),
    },
    async (c) => {
      const auth = requireAuthzContext(c);
      const body = c.req.valid("json");
      const created = await service.createJob(body, auth, getRequestPreferences(c).locale);
      return c.json(created, 201);
    },
  );

  router.openapi(
    {
      ...replaceJobRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.MONITOR_JOB_UPDATE,
        blockImpersonation: true,
        audit: { action: "monitor:job:update", failClosedRequestFields: ["payload"] },
      }),
    },
    async (c) => {
      const body = c.req.valid("json");
      return c.json(
        await service.updateJob(
          c.req.valid("param").id,
          { timeoutMs: null, remark: null, payload: null, ...body },
          getRequestPreferences(c).locale,
          requireAuthzContext(c),
        ),
        200,
      );
    },
  );

  router.openapi(
    {
      ...updateJobRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.MONITOR_JOB_UPDATE,
        blockImpersonation: true,
        audit: { action: "monitor:job:update", failClosedRequestFields: ["payload"] },
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const body = c.req.valid("json");
      const updated = await service.updateJob(
        id,
        body,
        getRequestPreferences(c).locale,
        requireAuthzContext(c),
      );
      return c.json(updated, 200);
    },
  );

  router.openapi(
    {
      ...toggleJobStatusRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.MONITOR_JOB_UPDATE,
        blockImpersonation: true,
        audit: "monitor:job:status",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const { status } = c.req.valid("json");
      const updated = await service.setJobStatus(
        id,
        status,
        getRequestPreferences(c).locale,
        requireAuthzContext(c),
      );
      return c.json(updated, 200);
    },
  );

  router.openapi(
    {
      ...deleteJobRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.MONITOR_JOB_DELETE,
        rateTier: "sensitive",
        blockImpersonation: true,
        audit: "monitor:job:delete",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const result = await service.deleteJob(id);
      return c.json(result, 200);
    },
  );

  router.openapi(
    {
      ...runJobNowRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.MONITOR_JOB_RUN,
        rateTier: "sensitive",
        blockImpersonation: true,
        audit: "monitor:job:run",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const result = await service.triggerManualRun(
        id,
        getRequestPreferences(c).locale,
        requireAuthzContext(c),
      );
      return c.json(result, 202);
    },
  );

  router.openapi(
    {
      ...listJobLogsRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_JOB_LOG_LIST }),
    },
    async (c) => {
      const query = c.req.valid("query");
      return c.json(await service.listJobLogs(query), 200);
    },
  );

  router.openapi(
    {
      ...getJobLogDetailRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.MONITOR_JOB_LOG_LIST }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      return c.json(await service.getJobLogById(id), 200);
    },
  );

  return router;
}
