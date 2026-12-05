import { createRoute } from "@hono/zod-openapi";
import type { AuthInstance } from "@workspace/auth/server";
import { ERROR_CODES } from "@workspace/shared";
import type { Pool } from "pg";

import { apiErrorResponseSchema, createOpenAPIApp } from "../../lib/openapi";
import {
  createAuthMiddleware,
  requireAuthContext,
  toCurrentSessionDto,
} from "../../middlewares/auth";
import type { AuthzService } from "../authz/service";
import { currentSessionResponseSchema } from "../me/schema";
import { createSessionGovernanceService } from "./service";

function isRecoverableImpersonationError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: unknown; statusCode?: unknown; message?: unknown };
  if (candidate.name !== "APIError") return false;
  if (typeof candidate.statusCode === "number" && candidate.statusCode < 500) {
    return true;
  }
  const message = typeof candidate.message === "string" ? candidate.message : "";
  return (
    message.includes("Failed to find admin session") ||
    message.includes("You are not impersonating anyone")
  );
}

const stopImpersonatingRoute = createRoute({
  method: "post",
  path: "/api/sessions/stop-impersonating",
  tags: ["Sessions"],
  summary: "Stop active Impersonation and restore original operator Session",
  responses: {
    200: {
      description: "Impersonation stopped and original Session restored",
      content: {
        "application/json": {
          schema: currentSessionResponseSchema,
        },
      },
    },
    400: {
      description: "Current Session is not impersonating any User or operator cookie is invalid",
      content: {
        "application/json": {
          schema: apiErrorResponseSchema,
        },
      },
    },
    401: {
      description: "Unauthenticated",
      content: {
        "application/json": {
          schema: apiErrorResponseSchema,
        },
      },
    },
    403: {
      description: "Impersonating operator disabled",
      content: {
        "application/json": {
          schema: apiErrorResponseSchema,
        },
      },
    },
  },
});

export function createSessionsRoute(auth: AuthInstance, pool: Pool, authzService?: AuthzService) {
  const router = createOpenAPIApp();
  const authMiddleware = createAuthMiddleware({
    auth,
    pool,
    authzService,
    allowBannedWhenImpersonating: true,
  });
  const sessionGovernance = createSessionGovernanceService(auth, pool);

  router.use("/api/sessions/stop-impersonating", authMiddleware);

  router.openapi(stopImpersonatingRoute, async (c) => {
    const authCtx = requireAuthContext(c);

    if (!authCtx.impersonatedBy) {
      return c.json(
        {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: "Current session is not impersonating any user",
          requestId: c.get("requestId"),
        },
        400,
      );
    }

    let restored: Awaited<ReturnType<typeof sessionGovernance.stopImpersonating>>;
    try {
      restored = await sessionGovernance.stopImpersonating({
        headers: c.req.raw.headers,
      });
    } catch (error) {
      if (isRecoverableImpersonationError(error)) {
        return c.json(
          {
            code: ERROR_CODES.VALIDATION_ERROR,
            message: "Unable to restore original operator session",
            requestId: c.get("requestId"),
          },
          400,
        );
      }
      throw error;
    }

    for (const cookie of restored.setCookies) {
      c.header("Set-Cookie", cookie, { append: true });
    }

    return c.json(toCurrentSessionDto(restored), 200);
  });

  return router;
}
