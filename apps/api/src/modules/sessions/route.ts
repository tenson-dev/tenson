import { createRoute } from "@hono/zod-openapi";

import { DomainError } from "../../lib/errors";
import { appendSetCookies, createOpenAPIApp, jsonResponse } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { recordAuditDiff } from "../../middlewares/audit";
import { requireAuthContext } from "../../middlewares/auth";
import { currentSessionResponseSchema, toCurrentSessionDto } from "./schema";

export function createSessionsRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();

  const stopImpersonatingRoute = createRoute({
    method: "post",
    path: "/api/sessions/stop-impersonating",
    tags: ["Sessions"],
    summary: "Stop active Impersonation and restore original operator Session",
    middleware: runtime.protect({
      rateTier: "sensitive",
      audit: "system:session:stop-impersonating",
    }),
    responses: {
      200: jsonResponse(
        "Impersonation stopped and original Session restored",
        currentSessionResponseSchema,
      ),
      ...errorResponses(400, 401, 403),
    },
  });

  router.openapi(stopImpersonatingRoute, async (c) => {
    const authCtx = requireAuthContext(c);

    if (!authCtx.impersonatedBy) {
      throw DomainError.badRequest("errors.notImpersonating");
    }

    const restored = await runtime.sessionGovernance.stopImpersonating({
      sessionId: authCtx.sessionId,
      userId: authCtx.userId,
      impersonatedBy: authCtx.impersonatedBy,
    });

    recordAuditDiff({
      meta: {
        restoredUserId: restored.user.id,
        previousTargetUserId: authCtx.userId,
        operatorUserId: authCtx.impersonatedBy,
      },
    });

    appendSetCookies(c, restored.setCookies);

    return c.json(toCurrentSessionDto(restored), 200);
  });

  return router;
}
