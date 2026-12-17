import { createRoute, z } from "@hono/zod-openapi";
import { PERMISSIONS } from "@workspace/shared";

import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/openapi";
import type { ApiRuntime } from "../../lib/runtime";
import { requireAuthzContext } from "../../middlewares/auth";
import {
  createQuotaSchema,
  quotaParamSchema,
  quotaSchema,
  quotasQuerySchema,
  quotasResponseSchema,
  updateQuotaSchema,
  usageQuerySchema,
  usageResponseSchema,
} from "./schema";
import { createQuotaService } from "./service";

const tags = ["Metering"];
const errors = {
  ...errorResponses(400, 401, 402, 403, 503),
  429: {
    ...errorResponses(429)[429],
    headers: {
      "Retry-After": {
        description: "Seconds until the next permitted request",
        schema: { type: "integer" as const, minimum: 1 },
      },
    },
  },
};
const list = createRoute({
  method: "get",
  path: "/api/metering/quotas",
  tags,
  summary: "List quota policies in Data Scope",
  request: { query: quotasQuerySchema },
  responses: { 200: jsonResponse("Quota policies", quotasResponseSchema), ...errors },
});
const targets = createRoute({
  method: "get",
  path: "/api/metering/targets",
  tags,
  summary: "Find up to 50 quota targets in Data Scope",
  request: {
    query: z.object({
      scopeType: z.enum(["dept", "user"]),
      keyword: z.string().trim().max(100).optional(),
    }),
  },
  responses: {
    200: jsonResponse("Matching targets", z.array(z.object({ id: z.string(), name: z.string() }))),
    ...errors,
  },
});
const create = createRoute({
  method: "post",
  path: "/api/metering/quotas",
  tags,
  summary: "Create a quota policy",
  request: { body: requiredJsonBody(createQuotaSchema) },
  responses: {
    201: jsonResponse("Created policy", quotaSchema),
    ...errors,
    ...errorResponses(409),
  },
});
const update = createRoute({
  method: "patch",
  path: "/api/metering/quotas/{id}",
  tags,
  summary: "Change a quota limit without resetting consumption",
  request: { params: quotaParamSchema, body: requiredJsonBody(updateQuotaSchema) },
  responses: {
    200: jsonResponse("Updated policy", quotaSchema),
    ...errors,
    ...errorResponses(404),
  },
});
const remove = createRoute({
  method: "delete",
  path: "/api/metering/quotas/{id}",
  tags,
  summary: "Delete a quota policy",
  request: { params: quotaParamSchema },
  responses: {
    200: jsonResponse("Deleted policy", z.object({ deleted: z.literal(true) })),
    ...errors,
    ...errorResponses(404),
  },
});
const usage = createRoute({
  method: "get",
  path: "/api/metering/usage",
  tags,
  summary: "Usage totals by Department for the last N UTC days including today",
  request: { query: usageQuerySchema },
  responses: { 200: jsonResponse("Scoped usage", usageResponseSchema), ...errors },
});

export const meteringRouteContracts = [list, targets, create, update, remove, usage];
export function createMeteringRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createQuotaService(runtime.db);
  const read = runtime.protect({ permission: PERMISSIONS.SYSTEM_METERING_LIST });
  router.openapi({ ...list, middleware: read }, async (c) =>
    c.json(await service.list(requireAuthzContext(c), c.req.valid("query")), 200),
  );
  router.openapi({ ...usage, middleware: read }, async (c) =>
    c.json(await service.usage(requireAuthzContext(c), c.req.valid("query")), 200),
  );
  router.openapi(
    { ...targets, middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_METERING_CREATE }) },
    async (c) => {
      const { scopeType, keyword } = c.req.valid("query");
      return c.json(await service.targets(requireAuthzContext(c), scopeType, keyword), 200);
    },
  );
  router.openapi(
    {
      ...create,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_METERING_CREATE,
        blockImpersonation: true,
        audit: "system:metering:create",
      }),
    },
    async (c) => c.json(await service.create(requireAuthzContext(c), c.req.valid("json")), 201),
  );
  router.openapi(
    {
      ...update,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_METERING_UPDATE,
        blockImpersonation: true,
        audit: "system:metering:update",
      }),
    },
    async (c) =>
      c.json(
        (await service.change(
          requireAuthzContext(c),
          c.req.valid("param").id,
          c.req.valid("json").limit,
        ))!,
        200,
      ),
  );
  router.openapi(
    {
      ...remove,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_METERING_DELETE,
        blockImpersonation: true,
        audit: "system:metering:delete",
      }),
    },
    async (c) => {
      await service.change(requireAuthzContext(c), c.req.valid("param").id, null);
      return c.json({ deleted: true as const }, 200);
    },
  );
  return router;
}
