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
  observabilitySettings,
  observabilityUpdate,
  publicObservabilitySettings,
  readObservabilityRow,
  saveObservabilitySettings,
  type ObservabilityOptions,
} from "./config";

const path = "/api/agents/settings/observability";
const tags = ["Agents"];
const errors = errorResponses(400, 401, 403, 429);
const responses = {
  200: jsonResponse("Agent observability settings", observabilitySettings),
  ...errors,
};

const read = createRoute({
  method: "get",
  path,
  tags,
  summary: "Get observability settings",
  description: "Read AI observability collector settings",
  responses,
});

const update = createRoute({
  method: "put",
  path,
  tags,
  summary: "Update observability settings",
  description: "Configure Phoenix and Langfuse AI observability collectors",
  request: { body: requiredJsonBody(observabilityUpdate) },
  responses,
});

export const observabilityRouteContracts = [read, update];

export function createObservabilityRoute(runtime: ApiRuntime, options: ObservabilityOptions = {}) {
  const router = createOpenAPIApp();
  router.openapi(
    {
      ...read,
      middleware: runtime.protect({
        blockImpersonation: true,
        permission: PERMISSIONS.AGENT_SETTING_READ,
      }),
    },
    async (c) =>
      c.json(
        publicObservabilitySettings(await readObservabilityRow(runtime.db), options.envObservers),
        200,
      ),
  );
  router.openapi(
    {
      ...update,
      middleware: runtime.protect({
        blockImpersonation: true,
        permission: PERMISSIONS.AGENT_SETTING_UPDATE,
        audit: { action: "agent:setting:update", omitRequestBody: true },
      }),
    },
    async (c) =>
      c.json(await saveObservabilitySettings(runtime, options, c.req.valid("json")), 200),
  );
  return router;
}
