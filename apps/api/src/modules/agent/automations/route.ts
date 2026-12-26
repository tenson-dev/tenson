import { createRoute, z } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../../lib/http/openapi";
import { previewNextRuns } from "../../../lib/infra/cron";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { requireAuthzContext } from "../../../middlewares/auth";
import { automationGrants } from "./grants";
import * as s from "./schema";
import { createAutomationService, normalizeAutomationCron } from "./service";

const tags = ["Agent Automations"];
const errors = errorResponses(400, 401, 403, 404, 409);
const path = "/api/agent/automations";
const byId = "/api/agent/automations/{id}";
const response = { 200: jsonResponse("Agent Automation", s.item), ...errors };
const list = createRoute({
  method: "get",
  path,
  tags,
  request: { query: s.listQuery },
  responses: { 200: jsonResponse("Agent Automations", s.page), ...errors },
});
const options = createRoute({
  method: "get",
  path: "/api/agent/automations/options",
  tags,
  responses: { 200: jsonResponse("Allowed choices", s.options), ...errors },
});
const preview = createRoute({
  method: "get",
  path: "/api/agent/automations/cron-preview",
  tags,
  request: { query: s.previewQuery },
  responses: { 200: jsonResponse("Upcoming triggers", s.previewResult), ...errors },
});
const detail = createRoute({
  method: "get",
  path: byId,
  tags,
  request: { params: s.params },
  responses: response,
});
const history = createRoute({
  method: "get",
  path: "/api/agent/automations/{id}/runs",
  tags,
  request: { params: s.params, query: s.historyQuery },
  responses: { 200: jsonResponse("Personal briefings", s.historyPage), ...errors },
});
const create = createRoute({
  method: "post",
  path,
  tags,
  request: { body: requiredJsonBody(s.createBody) },
  responses: { 201: jsonResponse("Created", s.item), ...errors },
});
const update = createRoute({
  method: "patch",
  path: byId,
  tags,
  request: { params: s.params, body: requiredJsonBody(s.updateBody) },
  responses: response,
});
const status = createRoute({
  method: "patch",
  path: "/api/agent/automations/{id}/status",
  tags,
  request: { params: s.params, body: requiredJsonBody(s.statusBody) },
  responses: response,
});
const remove = createRoute({
  method: "delete",
  path: byId,
  tags,
  request: { params: s.params },
  responses: { 200: jsonResponse("Deleted", z.object({ deleted: z.literal(true) })), ...errors },
});
const run = createRoute({
  method: "post",
  path: "/api/agent/automations/{id}/run",
  tags,
  request: { params: s.params, body: { content: { "application/json": { schema: s.runBody } } } },
  responses: { 202: jsonResponse("Accepted", z.object({ accepted: z.literal(true) })), ...errors },
});
const grantsPath = "/api/agent/automations/{id}/grants";
const listGrants = createRoute({
  method: "get",
  path: grantsPath,
  tags,
  request: { params: s.params },
  responses: { 200: jsonResponse("Granted and previously approved tools", s.grants), ...errors },
});
const addGrant = createRoute({
  method: "post",
  path: grantsPath,
  tags,
  request: { params: s.params, body: requiredJsonBody(s.grantBody) },
  responses: { 201: jsonResponse("Granted", s.grant), ...errors },
});
const revokeGrant = createRoute({
  method: "delete",
  path: "/api/agent/automations/{id}/grants/{grantId}",
  tags,
  request: { params: s.grantParams },
  responses: remove.responses,
});
export const automationRouteContracts = [
  listGrants,
  addGrant,
  revokeGrant,
  list,
  options,
  preview,
  detail,
  history,
  create,
  update,
  status,
  remove,
  run,
];

export function createAutomationRoute(runtime: ApiRuntime) {
  const app = createOpenAPIApp();
  const service = createAutomationService(runtime);
  const personal = { cookieOnly: true, blockImpersonation: true };
  const read = runtime.protect({
    permission: PERMISSIONS.AGENT_AUTOMATION_LIST,
    ...personal,
  });
  const grants = automationGrants(runtime);
  const grantPolicy = { permission: PERMISSIONS.AGENT_AUTOMATION_UPDATE, ...personal };
  app.openapi({ ...listGrants, middleware: read }, async (c) =>
    c.json(await grants.list(requireAuthzContext(c), c.req.valid("param").id), 200),
  );
  app.openapi(
    {
      ...addGrant,
      middleware: runtime.protect({ ...grantPolicy, audit: "agent:automation:grant" }),
    },
    async (c) =>
      c.json(
        await grants.add(
          requireAuthzContext(c),
          c.req.valid("param").id,
          c.req.valid("json").toolName,
        ),
        201,
      ),
  );
  app.openapi(
    {
      ...revokeGrant,
      middleware: runtime.protect({ ...grantPolicy, audit: "agent:automation:revoke" }),
    },
    async (c) => c.json(await grants.remove(requireAuthzContext(c), c.req.valid("param")), 200),
  );
  app.openapi({ ...list, middleware: read }, async (c) =>
    c.json(await service.list(requireAuthzContext(c), c.req.valid("query")), 200),
  );
  app.openapi({ ...options, middleware: read }, async (c) =>
    c.json(await service.options(requireAuthzContext(c)), 200),
  );
  app.openapi({ ...preview, middleware: read }, (c) => {
    const { expression, timezone } = c.req.valid("query");
    return c.json(
      {
        timezone,
        nextRuns: previewNextRuns(normalizeAutomationCron(expression), 5, new Date(), timezone),
      },
      200,
    );
  });
  app.openapi({ ...history, middleware: read }, async (c) =>
    c.json(
      await service.history(requireAuthzContext(c), c.req.valid("param").id, c.req.valid("query")),
      200,
    ),
  );
  app.openapi({ ...detail, middleware: read }, async (c) =>
    c.json(await service.detail(requireAuthzContext(c), c.req.valid("param").id), 200),
  );
  app.openapi(
    {
      ...create,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_AUTOMATION_CREATE,
        ...personal,
        audit: { action: "agent:automation:create", omitRequestBody: true },
      }),
    },
    async (c) =>
      c.json(await service.save(requireAuthzContext(c), { input: c.req.valid("json") }), 201),
  );
  app.openapi(
    {
      ...update,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_AUTOMATION_UPDATE,
        ...personal,
        audit: { action: "agent:automation:update", omitRequestBody: true },
      }),
    },
    async (c) =>
      c.json(
        await service.save(requireAuthzContext(c), {
          id: c.req.valid("param").id,
          input: c.req.valid("json"),
        }),
        200,
      ),
  );
  app.openapi(
    {
      ...status,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_AUTOMATION_UPDATE,
        ...personal,
        audit: "agent:automation:status",
      }),
    },
    async (c) =>
      c.json(
        await service.save(requireAuthzContext(c), {
          id: c.req.valid("param").id,
          input: c.req.valid("json"),
        }),
        200,
      ),
  );
  app.openapi(
    {
      ...remove,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_AUTOMATION_DELETE,
        ...personal,
        audit: "agent:automation:delete",
      }),
    },
    async (c) => c.json(await service.remove(requireAuthzContext(c), c.req.valid("param").id), 200),
  );
  app.openapi(
    {
      ...run,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_AUTOMATION_RUN,
        ...personal,
        rateTier: "sensitive",
        audit: "agent:automation:run",
      }),
    },
    async (c) =>
      c.json(
        await service.run(
          requireAuthzContext(c),
          c.req.valid("param").id,
          c.req.valid("json")?.skipDelivery ?? false,
        ),
        202,
      ),
  );
  return app;
}
