import { createRoute } from "@hono/zod-openapi";
import { changePasswordSchema } from "@tenson/shared";
import type { Context } from "hono";

import {
  errorResponses,
  type AppBindings,
  createOpenAPIApp,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthContext, requireAuthzContext } from "../../middlewares/auth";
import { toAuthzMeResponseDto } from "../authz/schema";
import { sessionRevocationResponseSchema } from "../sessions/schema";
import { createMeMfaRoute, meMfaRouteContracts } from "./mfa";
import { createMePreferencesService } from "./preferences";
import { createMeProfileService } from "./profile";
import {
  meResponseSchema,
  updateMePreferencesBodySchema,
  updateMeProfileBodySchema,
} from "./schema";
import { createMeSessionsRoute, meSessionsRouteContracts } from "./sessions";

const getCurrentSessionRoute = createRoute({
  method: "get",
  path: "/api/me",
  tags: ["Auth"],
  summary: "Get current user",
  description: "Get current authenticated User, Session, and Authorization Snapshot",
  responses: {
    200: jsonResponse(
      "Authenticated User, Session, and effective Authorization Snapshot",
      meResponseSchema,
    ),
    ...errorResponses(401, 403),
  },
});

const updateProfileRoute = createRoute({
  method: "patch",
  path: "/api/me/profile",
  tags: ["Auth"],
  summary: "Update profile",
  description: "Update the current User's display name and phone",
  request: {
    body: requiredJsonBody(updateMeProfileBodySchema),
  },
  responses: {
    200: jsonResponse("Updated profile", meResponseSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const updatePreferencesRoute = createRoute({
  method: "patch",
  path: "/api/me/preferences",
  tags: ["Auth"],
  summary: "Update preferences",
  description: "Update the current User's Locale and Time Zone",
  request: {
    body: requiredJsonBody(updateMePreferencesBodySchema),
  },
  responses: {
    200: jsonResponse("Updated preferences", meResponseSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const changePasswordRoute = createRoute({
  method: "post",
  path: "/api/me/password",
  tags: ["Auth"],
  summary: "Change password",
  description: "Change the current User's password and optionally revoke other Sessions",
  request: {
    body: requiredJsonBody(changePasswordSchema),
  },
  responses: {
    200: jsonResponse("Password changed", sessionRevocationResponseSchema),
    ...errorResponses(400, 401, 403, 429),
  },
});

export const meRouteContracts = [
  getCurrentSessionRoute,
  updateProfileRoute,
  updatePreferencesRoute,
  changePasswordRoute,
  ...meSessionsRouteContracts,
  ...meMfaRouteContracts,
];

export function createMeRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const profile = createMeProfileService(runtime.db, runtime.fieldCryptoKeyRing);
  const preferences = createMePreferencesService(runtime.db);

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

  router.openapi({ ...getCurrentSessionRoute, middleware: runtime.protect() }, async (c) =>
    c.json(await getMe(c), 200),
  );

  router.openapi(
    {
      ...updateProfileRoute,
      middleware: runtime.protect({
        blockImpersonation: true,
        audit: { action: "me:profile:update", failClosedRequestFields: ["phone"] },
      }),
    },
    async (c) => {
      await profile.update(requireAuthContext(c).userId, c.req.valid("json"));
      return c.json(await getMe(c), 200);
    },
  );

  router.openapi(
    {
      ...updatePreferencesRoute,
      middleware: runtime.protect({
        blockImpersonation: true,
        audit: { action: "me:preferences:update" },
      }),
    },
    async (c) => {
      await preferences.update(requireAuthContext(c).userId, c.req.valid("json"));
      return c.json(await getMe(c), 200);
    },
  );

  router.openapi(
    {
      ...changePasswordRoute,
      middleware: runtime.protect({
        allowPasswordChange: true,
        blockImpersonation: true,
        rateTier: "sensitive",
        audit: {
          action: "me:password:change",
          failClosedRequestFields: ["currentPassword", "newPassword"],
        },
      }),
    },
    async (c) => {
      const result = await runtime.sessionGovernance.changeOwnPassword(
        requireAuthContext(c),
        c.req.valid("json"),
      );
      return c.json(result, 200);
    },
  );

  return router.route("/", createMeSessionsRoute(runtime)).route("/", createMeMfaRoute(runtime));
}
