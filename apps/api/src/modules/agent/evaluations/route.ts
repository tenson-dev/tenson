import { createRoute, z } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import { getRequestPreferences } from "../../../lib/http/i18n";
import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../../lib/http/openapi";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { requireAuthzContext } from "../../../middlewares/auth";
import { getOverview, listLowScores } from "./quality";
import * as s from "./schema";
import { createDatasetService } from "./service";

const tags = ["Agents"];
const errors = errorResponses(400, 401, 403, 404, 409, 429);
const overview = createRoute({
  method: "get",
  path: "/api/agents/evaluations/overview",
  tags,
  summary: "Quality overview",
  request: { query: s.filters },
  responses: { 200: jsonResponse("Quality overview", s.overview), ...errors },
});
const low = createRoute({
  method: "get",
  path: "/api/agents/evaluations/low-scores",
  tags,
  summary: "Low scores",
  request: { query: s.lowQuery },
  responses: { 200: jsonResponse("Low scores", s.lowScores), ...errors },
});
const list = createRoute({
  method: "get",
  path: "/api/agents/evaluations/datasets",
  tags,
  summary: "List evaluation datasets",
  description: "Evaluation Datasets and available targets",
  responses: {
    200: jsonResponse("Evaluation Datasets and available targets", s.datasetList),
    ...errors,
  },
});
const create = createRoute({
  method: "post",
  path: "/api/agents/evaluations/datasets",
  tags,
  summary: "Create Evaluation Dataset",
  request: { body: requiredJsonBody(s.datasetBody) },
  responses: { 201: jsonResponse("Create Evaluation Dataset", s.dataset), ...errors },
});
const update = createRoute({
  method: "put",
  path: "/api/agents/evaluations/datasets/{id}",
  tags,
  summary: "Update Evaluation Dataset",
  request: { params: s.datasetParams, body: requiredJsonBody(s.datasetBody) },
  responses: { 200: jsonResponse("Update Evaluation Dataset", s.dataset), ...errors },
});
const remove = createRoute({
  method: "delete",
  path: "/api/agents/evaluations/datasets/{id}",
  tags,
  summary: "Archive Evaluation Dataset",
  request: { params: s.datasetParams },
  responses: {
    200: jsonResponse("Archive Evaluation Dataset", z.object({ deleted: z.literal(true) })),
    ...errors,
  },
});
const history = createRoute({
  method: "get",
  path: "/api/agents/evaluations/datasets/{id}/runs",
  tags,
  summary: "Regression history",
  request: { params: s.datasetParams },
  responses: { 200: jsonResponse("Regression history", z.array(s.run)), ...errors },
});
const trigger = createRoute({
  method: "post",
  path: "/api/agents/evaluations/datasets/{id}/runs",
  tags,
  summary: "Run regression",
  request: { params: s.datasetParams, body: requiredJsonBody(s.runBody) },
  responses: { 202: jsonResponse("Run regression", s.run), ...errors },
});
const compare = createRoute({
  method: "get",
  path: "/api/agents/evaluations/runs/compare",
  tags,
  summary: "Compare regression runs",
  request: { query: s.compareQuery },
  responses: { 200: jsonResponse("Compare regression runs", s.comparison), ...errors },
});
const detail = createRoute({
  method: "get",
  path: "/api/agents/evaluations/runs/{runId}",
  tags,
  summary: "Regression results",
  request: { params: s.runParams },
  responses: { 200: jsonResponse("Regression results", s.detail), ...errors },
});
export const evaluationRouteContracts = [
  overview,
  low,
  list,
  create,
  update,
  remove,
  history,
  trigger,
  compare,
  detail,
];
export function createEvaluationRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createDatasetService(runtime);
  const quality = runtime.protect({
    permission: PERMISSIONS.AGENT_RUN_LIST,
    blockImpersonation: true,
  });
  const read = runtime.protect({
    permission: PERMISSIONS.AGENT_EVALUATION_LIST,
    blockImpersonation: true,
  });
  router.openapi({ ...overview, middleware: quality }, async (c) => {
    const actor = requireAuthzContext(c);
    return c.json(
      await getOverview(runtime.db, actor, c.req.valid("query"), getRequestPreferences(c).timezone),
      200,
    );
  });
  router.openapi({ ...low, middleware: quality }, async (c) => {
    const actor = requireAuthzContext(c);
    return c.json(
      await listLowScores(
        runtime.db,
        actor,
        c.req.valid("query"),
        getRequestPreferences(c).timezone,
      ),
      200,
    );
  });
  router.openapi({ ...list, middleware: read }, async (c) => {
    const actor = requireAuthzContext(c);
    return c.json(await service.list(actor), 200);
  });
  router.openapi(
    {
      ...create,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_EVALUATION_CREATE,
        blockImpersonation: true,
        audit: { action: PERMISSIONS.AGENT_EVALUATION_CREATE, omitRequestBody: true },
      }),
    },
    async (c) => {
      const actor = requireAuthzContext(c);
      return c.json(await service.write(actor, c.req.valid("json")), 201);
    },
  );
  router.openapi(
    {
      ...update,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_EVALUATION_UPDATE,
        blockImpersonation: true,
        audit: { action: PERMISSIONS.AGENT_EVALUATION_UPDATE, omitRequestBody: true },
      }),
    },
    async (c) => {
      const actor = requireAuthzContext(c);
      return c.json(await service.write(actor, c.req.valid("json"), c.req.valid("param").id), 200);
    },
  );
  router.openapi(
    {
      ...remove,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_EVALUATION_DELETE,
        blockImpersonation: true,
        audit: { action: PERMISSIONS.AGENT_EVALUATION_DELETE, omitRequestBody: true },
      }),
    },
    async (c) => {
      const actor = requireAuthzContext(c);
      return c.json(await service.remove(actor, c.req.valid("param").id), 200);
    },
  );
  router.openapi({ ...history, middleware: read }, async (c) => {
    const actor = requireAuthzContext(c);
    return c.json(await service.history(actor, c.req.valid("param").id), 200);
  });
  router.openapi(
    {
      ...trigger,
      middleware: runtime.protect({
        permission: PERMISSIONS.AGENT_EVALUATION_RUN,
        blockImpersonation: true,
        audit: { action: PERMISSIONS.AGENT_EVALUATION_RUN, omitRequestBody: true },
      }),
    },
    async (c) => {
      const actor = requireAuthzContext(c);
      return c.json(
        await service.trigger(
          actor,
          c.req.valid("param").id,
          c.req.valid("json"),
          c.get("apiKeyId"),
        ),
        202,
      );
    },
  );
  router.openapi({ ...compare, middleware: read }, async (c) => {
    const actor = requireAuthzContext(c);
    return c.json(
      await service.compare(
        actor,
        c.req.valid("query").baseRunId,
        c.req.valid("query").targetRunId,
      ),
      200,
    );
  });
  router.openapi({ ...detail, middleware: read }, async (c) => {
    const actor = requireAuthzContext(c);
    return c.json(await service.detail(actor, c.req.valid("param").runId), 200);
  });
  return router;
}
