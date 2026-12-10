import { createRoute } from "@hono/zod-openapi";
import { changePasswordSchema } from "@workspace/shared";
import type { Context } from "hono";

import { type AppBindings, createOpenAPIApp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { requireAuthContext, requireAuthzContext } from "../../middlewares/auth";
import { toAuthzMeResponseDto } from "../authz/schema";
import { sessionRevocationResponseSchema } from "../sessions/schema";
import { createMeProfileService } from "./profile";
import { meResponseSchema, updateMeProfileBodySchema } from "./schema";
import { createMeSessionsRoute } from "./sessions";

export function createMeRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const profile = createMeProfileService(runtime.db, runtime.fieldCryptoKeyRing);

  const getCurrentSessionRoute = createRoute({
    method: "get",
    path: "/api/me",
    tags: ["Auth"],
    summary: "Get current authenticated User, Session, and Authorization Snapshot",
    middleware: runtime.protect(),
    responses: {
      200: {
        description: "Authenticated User, Session, and effective Authorization Snapshot",
        content: {
          "application/json": {
            schema: meResponseSchema,
          },
        },
      },
      ...errorResponses(401, 403),
    },
  });

  async function getMe(c: Context<AppBindings>) {
    const authCtx = requireAuthContext(c);
    const authz = requireAuthzContext(c);

    return {
      userId: authCtx.userId,
      sessionId: authCtx.sessionId,
      impersonatedBy: authCtx.impersonatedBy,
      authz: toAuthzMeResponseDto(authz),
      ...(await profile.get(authCtx.userId)),
    };
  }

  router.openapi(getCurrentSessionRoute, async (c) => c.json(await getMe(c), 200));

  const updateProfileRoute = createRoute({
    method: "patch",
    path: "/api/me/profile",
    tags: ["Auth"],
    summary: "Update the current User's display name and phone",
    middleware: runtime.protect({
      blockImpersonation: true,
      audit: { action: "me:profile:update", failClosedRequestFields: ["phone"] },
    }),
    request: {
      body: {
        required: true,
        content: { "application/json": { schema: updateMeProfileBodySchema } },
      },
    },
    responses: {
      200: {
        description: "Updated profile",
        content: { "application/json": { schema: meResponseSchema } },
      },
      ...errorResponses(400, 401, 403, 404),
    },
  });

  router.openapi(updateProfileRoute, async (c) => {
    await profile.update(requireAuthContext(c).userId, c.req.valid("json"));
    return c.json(await getMe(c), 200);
  });

  const changePasswordRoute = createRoute({
    method: "post",
    path: "/api/me/password",
    tags: ["Auth"],
    summary: "Change the current User's password and optionally revoke other Sessions",
    middleware: runtime.protect({
      blockImpersonation: true,
      rateTier: "sensitive",
      audit: {
        action: "me:password:change",
        failClosedRequestFields: ["currentPassword", "newPassword"],
      },
    }),
    request: {
      body: { required: true, content: { "application/json": { schema: changePasswordSchema } } },
    },
    responses: {
      200: {
        description: "Password changed",
        content: { "application/json": { schema: sessionRevocationResponseSchema } },
      },
      ...errorResponses(400, 401, 403, 429),
    },
  });

  router.openapi(changePasswordRoute, async (c) => {
    const result = await runtime.sessionGovernance.changeOwnPassword(
      requireAuthContext(c),
      c.req.raw.headers,
      c.req.valid("json"),
    );
    return c.json(result, 200);
  });

  return router.route("/", createMeSessionsRoute(runtime));
}
