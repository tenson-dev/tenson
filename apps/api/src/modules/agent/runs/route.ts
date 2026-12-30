import { createRoute, z } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import { getRequestPreferences } from "../../../lib/http/i18n";
import { createOpenAPIApp, errorResponses, jsonResponse } from "../../../lib/http/openapi";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { recordAuditDiff } from "../../../middlewares/audit";
import { requireAuthzContext } from "../../../middlewares/auth";
import { buildAttachmentContentDisposition } from "../../storage/transport/s3";
import { buildRunBundle, renderRunReport } from "./export";
import {
  runBundleSchema,
  agentRunDetailSchema,
  agentRunIdParamSchema,
  listAgentRunsQuerySchema,
  listAgentRunsResponseSchema,
} from "./schema";
import { createAgentRunsService } from "./service";

const tags = ["Agents"];

const listAgentRunsRoute = createRoute({
  method: "get",
  path: "/api/agent/runs",
  tags,
  summary: "List agent runs",
  description: "Paginated Agent Run operational search scoped by RBAC Data Scope",
  request: { query: listAgentRunsQuerySchema },
  responses: {
    200: jsonResponse("Paginated Agent Runs", listAgentRunsResponseSchema),
    ...errorResponses(400, 401, 403),
  },
});

const getAgentRunDetailRoute = createRoute({
  method: "get",
  path: "/api/agent/runs/{runId}",
  tags,
  summary: "Get run evidence",
  description: "Get Run Evidence and the visible HITL chain for one Agent Run",
  request: {
    params: agentRunIdParamSchema,
    query: listAgentRunsQuerySchema.pick({ automationId: true }),
  },
  responses: {
    200: jsonResponse("Agent Run detail", agentRunDetailSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const exportRunRoute = createRoute({
  method: "get",
  path: "/api/agent/runs/{runId}/export",
  tags,
  summary: "Export run evidence",
  description: "Download redacted Run Evidence for a visible HITL chain",
  request: {
    params: agentRunIdParamSchema,
    query: z.object({ format: z.enum(["json", "markdown"]) }),
  },
  responses: {
    200: {
      description: "Run Evidence attachment",
      content: {
        "application/json": { schema: runBundleSchema },
        "text/markdown": { schema: z.string() },
      },
    },
    ...errorResponses(400, 401, 403, 404, 429),
  },
});
export const agentRunsRouteContracts = [listAgentRunsRoute, getAgentRunDetailRoute, exportRunRoute];

export function createAgentRunsRoute(
  runtime: ApiRuntime,
  options: { readonly phoenixUrl?: string | (() => string | undefined) } = {},
) {
  const router = createOpenAPIApp();
  const service = createAgentRunsService(runtime.db, { phoenixUrl: options.phoenixUrl });

  router.openapi(
    {
      ...listAgentRunsRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_RUN_LIST,
        blockImpersonation: true,
      }),
    },
    async (c) => {
      const query = c.req.valid("query");
      const actor = requireAuthzContext(c);
      const { timezone } = getRequestPreferences(c);
      return c.json(await service.listRuns(query, actor, timezone), 200);
    },
  );

  router.openapi(
    {
      ...getAgentRunDetailRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_RUN_LIST,
        blockImpersonation: true,
      }),
    },
    async (c) => {
      const { runId } = c.req.valid("param");
      const actor = requireAuthzContext(c);
      return c.json(await service.getRunById(runId, actor, c.req.valid("query").automationId), 200);
    },
  );

  router.openapi(
    {
      ...exportRunRoute,
      middleware: runtime.protect({
        permission: [PERMISSIONS.AGENT_RUN_LIST, PERMISSIONS.AGENT_RUN_EXPORT],
        blockImpersonation: true,
        rateTier: "sensitive",
        audit: { action: PERMISSIONS.AGENT_RUN_EXPORT, omitRequestBody: true },
      }),
    },
    async (c) => {
      const { runId } = c.req.valid("param");
      const { format } = c.req.valid("query");
      const report = buildRunBundle(runId, await service.exportRuns(runId, requireAuthzContext(c)));
      recordAuditDiff({
        meta: { primaryRunId: runId, format, chainedRunCount: report.meta.chainedRunCount },
      });
      c.header("Cache-Control", "no-store");
      const ext = format === "json" ? "json" : "md";
      c.header(
        "Content-Disposition",
        buildAttachmentContentDisposition(`tenson-run-evidence-${runId}.${ext}`),
      );
      if (format === "json") return c.json(report, 200);
      return c.body(renderRunReport(report, getRequestPreferences(c).locale), 200, {
        "Content-Type": "text/markdown; charset=utf-8",
      });
    },
  );
  return router;
}
