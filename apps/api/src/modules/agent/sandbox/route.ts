import { createRoute, z } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../../lib/http/openapi";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { recordAuditDiff } from "../../../middlewares/audit";
import {
  sandboxSettings,
  sandboxUpdate,
  readConfig,
  publicSettings,
  saveSettings,
  connectSandbox,
  type SandboxOptions,
} from "./config";

const path = "/api/agents/settings/sandbox";
const tags = ["Agents"];
const errors = errorResponses(400, 401, 403, 429);
const responses = { 200: jsonResponse("Sandbox settings", sandboxSettings), ...errors };
const read = createRoute({
  method: "get",
  path,
  tags,
  summary: "Read sandbox settings",
  responses,
});
const update = createRoute({
  method: "put",
  path,
  tags,
  summary: "Update sandbox settings",
  description: "Configure isolated code execution",
  request: { body: requiredJsonBody(sandboxUpdate) },
  responses,
});
const test = createRoute({
  method: "post",
  path: "/api/agents/settings/sandbox/test",
  tags,
  summary: "Test sandbox gateway",
  description: "Probe the saved sandbox gateway",
  responses: {
    200: jsonResponse("Gateway availability", z.object({ ok: z.boolean(), latencyMs: z.number() })),
    ...errors,
  },
});
export const sandboxRouteContracts = [read, update, test];
export function createSandboxRoute(runtime: ApiRuntime, options: SandboxOptions) {
  const router = createOpenAPIApp();
  router.openapi(
    {
      ...read,
      middleware: runtime.protect({
        blockImpersonation: true,
        permission: PERMISSIONS.AGENT_SETTING_READ,
      }),
    },
    async (c) => c.json(publicSettings(await readConfig(runtime.db)), 200),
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
    async (c) => c.json(await saveSettings(runtime, options, c.req.valid("json")), 200),
  );
  router.openapi(
    {
      ...test,
      middleware: runtime.protect({
        blockImpersonation: true,
        permission: PERMISSIONS.AGENT_SETTING_UPDATE,
        audit: { action: "agent:sandbox:test", omitRequestBody: true },
      }),
    },
    async (c) => {
      const { ok, latencyMs } = await connectSandbox(runtime, options, c.req.raw.signal);
      recordAuditDiff({ meta: { ok, latencyMs } });
      return c.json({ ok, latencyMs }, 200);
    },
  );
  return router;
}
