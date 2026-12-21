import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../../lib/openapi";
import type { ApiRuntime } from "../../../lib/runtime";
import { requireAuthContext, requireAuthzContext } from "../../../middlewares/auth";
import { decideApproval } from "./decision";
import {
  accepted,
  decisionBody,
  approvalItem,
  approvalPage,
  approvalParams,
  approvalQuery,
} from "./schema";
import { getApproval, listApprovals } from "./service";

const tags = ["Agents"];
const list = createRoute({
  method: "get",
  path: "/api/agents/approvals",
  tags,
  summary: "List eligible write approvals",
  request: { query: approvalQuery },
  responses: {
    200: jsonResponse("Approval inbox", approvalPage),
    ...errorResponses(400, 401, 403),
  },
});
const detail = createRoute({
  method: "get",
  path: "/api/agents/approvals/{interruptId}",
  tags,
  summary: "Inspect a write approval",
  request: { params: approvalParams },
  responses: { 200: jsonResponse("Approval", approvalItem), ...errorResponses(400, 401, 403, 404) },
});
const decide = createRoute({
  method: "post",
  path: "/api/agents/approvals/{interruptId}/decide",
  tags,
  summary: "Decide a pending write approval",
  request: { params: approvalParams, body: requiredJsonBody(decisionBody) },
  responses: {
    202: jsonResponse("Decision accepted", accepted),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});
export const approvalRouteContracts = [list, detail, decide];
export function createApprovalRoute(runtime: ApiRuntime) {
  const app = createOpenAPIApp();
  const policy = { permission: PERMISSIONS.AGENT_RUN_LIST, cookieOnly: true };
  app.openapi({ ...list, middleware: runtime.protect(policy) }, async (c) =>
    c.json(await listApprovals(runtime, requireAuthzContext(c), c.req.valid("query")), 200),
  );
  app.openapi({ ...detail, middleware: runtime.protect(policy) }, async (c) =>
    c.json(
      await getApproval(runtime, requireAuthzContext(c), c.req.valid("param").interruptId),
      200,
    ),
  );
  app.openapi(
    {
      ...decide,
      middleware: runtime.protect({
        ...policy,
        blockImpersonation: true,
        rateTier: "mutation",
        audit: { action: "agent:approval:decide", omitRequestBody: true },
      }),
    },
    async (c) => {
      const { sessionId } = requireAuthContext(c);
      await decideApproval(
        runtime,
        requireAuthzContext(c).userId,
        sessionId,
        c.req.valid("param").interruptId,
        c.req.valid("json"),
      );
      return c.json({ accepted: true as const }, 202);
    },
  );
  return app;
}
