import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@workspace/shared";

import { createOpenAPIApp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import {
  auditLogDetailSchema,
  auditLogIdParamSchema,
  listAuditLogsQuerySchema,
  listAuditLogsResponseSchema,
  listLoginLogsQuerySchema,
  listLoginLogsResponseSchema,
} from "./schema";
import { createLogsService } from "./service";

export function createLogsRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createLogsService(runtime.db);

  const listAuditLogsRoute = createRoute({
    method: "get",
    path: "/api/logs/audit",
    tags: ["Logs"],
    summary: "Paginated Audit Log search with actor, Impersonation, action, and date range filters",
    middleware: runtime.protect({ permission: PERMISSIONS.LOG_AUDIT_LIST }),
    request: { query: listAuditLogsQuerySchema },
    responses: {
      200: {
        description: "Paginated Audit Logs",
        content: { "application/json": { schema: listAuditLogsResponseSchema } },
      },
      ...errorResponses(400, 401, 403),
    },
  });

  const getAuditLogDetailRoute = createRoute({
    method: "get",
    path: "/api/logs/audit/{id}",
    tags: ["Logs"],
    summary: "Get Audit Log detail including redacted request payload and before/after Diff",
    middleware: runtime.protect({ permission: PERMISSIONS.LOG_AUDIT_LIST }),
    request: { params: auditLogIdParamSchema },
    responses: {
      200: {
        description: "Audit Log detail",
        content: { "application/json": { schema: auditLogDetailSchema } },
      },
      ...errorResponses(400, 401, 403, 404),
    },
  });

  const listLoginLogsRoute = createRoute({
    method: "get",
    path: "/api/logs/login",
    tags: ["Logs"],
    summary: "Paginated Login Log search with username/IP keyword, status, and date range filters",
    middleware: runtime.protect({ permission: PERMISSIONS.LOG_LOGIN_LIST }),
    request: { query: listLoginLogsQuerySchema },
    responses: {
      200: {
        description: "Paginated Login Logs",
        content: { "application/json": { schema: listLoginLogsResponseSchema } },
      },
      ...errorResponses(400, 401, 403),
    },
  });

  router.openapi(listAuditLogsRoute, async (c) => {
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
        sortBy: query.sortBy,
        sortOrder: query.sortOrder,
      }),
      200,
    );
  });

  router.openapi(getAuditLogDetailRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await service.getAuditLogById(id), 200);
  });

  router.openapi(listLoginLogsRoute, async (c) => {
    const query = c.req.valid("query");
    return c.json(await service.listLoginLogs(query), 200);
  });

  return router;
}
