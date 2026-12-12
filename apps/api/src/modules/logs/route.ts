import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@workspace/shared";

import { errorResponses, createOpenAPIApp, jsonResponse } from "../../lib/openapi";
import type { ApiRuntime } from "../../lib/runtime";
import {
  auditLogDetailSchema,
  auditLogIdParamSchema,
  listAuditLogsQuerySchema,
  listAuditLogsResponseSchema,
  listLoginLogsQuerySchema,
  listLoginLogsResponseSchema,
} from "./schema";
import { createLogsService } from "./service";

const listAuditLogsRoute = createRoute({
  method: "get",
  path: "/api/logs/audit",
  tags: ["Logs"],
  summary: "Paginated Audit Log search with actor, Impersonation, action, and date range filters",
  request: { query: listAuditLogsQuerySchema },
  responses: {
    200: jsonResponse("Paginated Audit Logs", listAuditLogsResponseSchema),
    ...errorResponses(400, 401, 403),
  },
});

const getAuditLogDetailRoute = createRoute({
  method: "get",
  path: "/api/logs/audit/{id}",
  tags: ["Logs"],
  summary: "Get Audit Log detail including redacted request payload and before/after Diff",
  request: { params: auditLogIdParamSchema },
  responses: {
    200: jsonResponse("Audit Log detail", auditLogDetailSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const listLoginLogsRoute = createRoute({
  method: "get",
  path: "/api/logs/login",
  tags: ["Logs"],
  summary: "Paginated Login Log search with username/IP keyword, status, and date range filters",
  request: { query: listLoginLogsQuerySchema },
  responses: {
    200: jsonResponse("Paginated Login Logs", listLoginLogsResponseSchema),
    ...errorResponses(400, 401, 403),
  },
});

export const logsRouteContracts = [listAuditLogsRoute, getAuditLogDetailRoute, listLoginLogsRoute];

export function createLogsRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createLogsService(runtime.db);

  router.openapi(
    {
      ...listAuditLogsRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.LOG_AUDIT_LIST }),
    },
    async (c) => {
      const query = c.req.valid("query");
      return c.json(
        await service.listAuditLogs({
          page: query.page,
          pageSize: query.pageSize,
          keyword: query.keyword,
          action: query.action,
          userId: query.userId,
          statusCode: query.statusCode,
          impersonatedOnly: query.impersonatedOnly === "true",
          startAt: query.startAt,
          endAt: query.endAt,
          endBefore: query.endBefore,
          sortBy: query.sortBy,
          sortOrder: query.sortOrder,
        }),
        200,
      );
    },
  );

  router.openapi(
    {
      ...getAuditLogDetailRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.LOG_AUDIT_LIST }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      return c.json(await service.getAuditLogById(id), 200);
    },
  );

  router.openapi(
    {
      ...listLoginLogsRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.LOG_LOGIN_LIST }),
    },
    async (c) => {
      const query = c.req.valid("query");
      return c.json(await service.listLoginLogs(query), 200);
    },
  );

  return router;
}
