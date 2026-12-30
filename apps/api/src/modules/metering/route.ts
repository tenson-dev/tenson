import { createRoute, z } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";
import {
  agentSettingsRegistry,
  METERING_ENFORCEMENT_MODES,
  meteringEnforcementModeSetting,
} from "@tenson/shared/settings";

import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthzContext } from "../../middlewares/auth";
import { loadMeteringEnforcementMode } from "../agent/policy/settings";
import { createSettingsService } from "../settings/service";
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
  summary: "List quota policies",
  description: "List quota policies in Data Scope",
  request: { query: quotasQuerySchema },
  responses: { 200: jsonResponse("Quota policies", quotasResponseSchema), ...errors },
});
const targets = createRoute({
  method: "get",
  path: "/api/metering/targets",
  tags,
  summary: "List quota targets",
  description: "Find up to 50 quota targets in Data Scope",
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
  summary: "Create quota policy",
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
  summary: "Update quota limit",
  description: "Change a quota limit without resetting consumption",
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
  summary: "Delete quota policy",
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
  summary: "Get usage summary",
  description: "Usage totals by Department for the last N UTC days including today",
  request: { query: usageQuerySchema },
  responses: { 200: jsonResponse("Scoped usage", usageResponseSchema), ...errors },
});

const enforcementModeSchema = z
  .object({
    mode: z.enum(METERING_ENFORCEMENT_MODES),
  })
  .openapi("MeteringEnforcementModeResponse");

const getEnforcementMode = createRoute({
  method: "get",
  path: "/api/metering/enforcement-mode",
  tags,
  summary: "Get enforcement mode",
  description: "Read current AI Metering enforcement mode",
  responses: { 200: jsonResponse("Enforcement mode", enforcementModeSchema), ...errors },
});

const updateEnforcementMode = createRoute({
  method: "patch",
  path: "/api/metering/enforcement-mode",
  tags,
  summary: "Update enforcement mode",
  description: "Update AI Metering enforcement mode",
  request: { body: requiredJsonBody(enforcementModeSchema) },
  responses: { 200: jsonResponse("Updated enforcement mode", enforcementModeSchema), ...errors },
});

export const meteringRouteContracts = [
  list,
  targets,
  create,
  update,
  remove,
  usage,
  getEnforcementMode,
  updateEnforcementMode,
];
export function createMeteringRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createQuotaService(runtime.db);
  const meteringSettings = createSettingsService(
    runtime.db,
    runtime.configValues,
    agentSettingsRegistry,
  );
  const read = runtime.protect({ permission: PERMISSIONS.AGENT_METERING_LIST });
  router.openapi({ ...getEnforcementMode, middleware: read }, async (c) =>
    c.json({ mode: await loadMeteringEnforcementMode(runtime.settings) }, 200),
  );
  router.openapi(
    {
      ...updateEnforcementMode,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_METERING_UPDATE,
        blockImpersonation: true,
        audit: "agent:metering:update",
      }),
    },
    async (c) => {
      const { mode } = c.req.valid("json");
      await meteringSettings.update(
        "metering",
        { [meteringEnforcementModeSetting.key]: mode },
        requireAuthzContext(c).userId,
      );
      return c.json({ mode }, 200);
    },
  );
  router.openapi({ ...list, middleware: read }, async (c) =>
    c.json(await service.list(requireAuthzContext(c), c.req.valid("query")), 200),
  );
  router.openapi({ ...usage, middleware: read }, async (c) =>
    c.json(await service.usage(requireAuthzContext(c), c.req.valid("query")), 200),
  );
  router.openapi(
    { ...targets, middleware: runtime.protect({ permission: PERMISSIONS.AGENT_METERING_CREATE }) },
    async (c) => {
      const { scopeType, keyword } = c.req.valid("query");
      return c.json(await service.targets(requireAuthzContext(c), scopeType, keyword), 200);
    },
  );
  router.openapi(
    {
      ...create,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_METERING_CREATE,
        blockImpersonation: true,
        audit: "agent:metering:create",
      }),
    },
    async (c) => c.json(await service.create(requireAuthzContext(c), c.req.valid("json")), 201),
  );
  router.openapi(
    {
      ...update,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_METERING_UPDATE,
        blockImpersonation: true,
        audit: "agent:metering:update",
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
        permission: PERMISSIONS.AGENT_METERING_DELETE,
        blockImpersonation: true,
        audit: "agent:metering:delete",
      }),
    },
    async (c) => {
      await service.change(requireAuthzContext(c), c.req.valid("param").id, null);
      return c.json({ deleted: true as const }, 200);
    },
  );
  return router;
}
