import { createRoute } from "@hono/zod-openapi";

import { DomainError } from "../../lib/errors";
import {
  errorResponses,
  appendSetCookies,
  createOpenAPIApp,
  jsonResponse,
} from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthContext } from "../../middlewares/auth";
import { currentSessionResponseSchema, toCurrentSessionDto } from "./schema";

const stopImpersonatingRoute = createRoute({
  method: "post",
  path: "/api/sessions/stop-impersonating",
  tags: ["Sessions"],
  summary: "Stop impersonating",
  description: "Stop active Impersonation and restore original operator Session",
  responses: {
    200: jsonResponse(
      "Impersonation stopped and original Session restored",
      currentSessionResponseSchema,
    ),
    ...errorResponses(400, 401, 403),
  },
});

export const sessionsRouteContracts = [stopImpersonatingRoute];

export function createSessionsRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();

  router.openapi(
    {
      ...stopImpersonatingRoute,
      middleware: runtime.protect({
        // The operator must leave Impersonation before either User can change their own password.
        allowPasswordChange: true,
        rateTier: "sensitive",
        audit: "system:session:stop-impersonating",
      }),
    },
    async (c) => {
      const authCtx = requireAuthContext(c);

      if (!authCtx.impersonatedBy) {
        throw DomainError.badRequest("errors.notImpersonating");
      }

      const restored = await runtime.sessionGovernance.stopImpersonating({
        sessionId: authCtx.sessionId,
        userId: authCtx.userId,
        impersonatedBy: authCtx.impersonatedBy,
      });

      appendSetCookies(c, restored.setCookies);

      return c.json(toCurrentSessionDto(restored), 200);
    },
  );

  return router;
}
