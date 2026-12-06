import { createRoute } from "@hono/zod-openapi";

import { DomainError } from "../../lib/errors";
import { createOpenAPIApp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { setAuditDiff } from "../../middlewares/audit";
import { requireAuthContext, toCurrentSessionDto } from "../../middlewares/auth";
import { currentSessionResponseSchema } from "../me/schema";

export function createSessionsRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();

  const stopImpersonatingRoute = createRoute({
    method: "post",
    path: "/api/sessions/stop-impersonating",
    tags: ["Sessions"],
    summary: "Stop active Impersonation and restore original operator Session",
    middleware: runtime.protect({
      allowImpersonationEscape: true,
      rateTier: "sensitive",
      audit: "system:session:stop-impersonating",
    }),
    responses: {
      200: {
        description: "Impersonation stopped and original Session restored",
        content: {
          "application/json": {
            schema: currentSessionResponseSchema,
          },
        },
      },
      ...errorResponses(400, 401, 403),
    },
  });

  router.openapi(stopImpersonatingRoute, async (c) => {
    const authCtx = requireAuthContext(c);

    if (!authCtx.impersonatedBy) {
      throw DomainError.badRequest("Current session is not impersonating any user");
    }

    const restored = await runtime.sessionGovernance.stopImpersonating({
      headers: c.req.raw.headers,
    });

    setAuditDiff(c, {
      meta: {
        restoredUserId: restored.user.id,
        previousTargetUserId: authCtx.userId,
        operatorUserId: authCtx.impersonatedBy,
      },
    });

    for (const cookie of restored.setCookies) {
      c.header("Set-Cookie", cookie, { append: true });
    }

    return c.json(toCurrentSessionDto(restored), 200);
  });

  return router;
}
