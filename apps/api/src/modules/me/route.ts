import { createRoute } from "@hono/zod-openapi";
import { changePasswordSchema } from "@workspace/shared";
import type { Context } from "hono";

import { createApiTranslator, getRequestPreferences } from "../../lib/i18n";
import {
  type AppBindings,
  createOpenAPIApp,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { requireAuthContext, requireAuthzContext } from "../../middlewares/auth";
import { toAuthzMeResponseDto } from "../authz/schema";
import { sessionRevocationResponseSchema } from "../sessions/schema";
import { createMePreferencesService } from "./preferences";
import { createMeProfileService } from "./profile";
import {
  meResponseSchema,
  updateMePreferencesBodySchema,
  updateMeProfileBodySchema,
} from "./schema";
import { createMeSessionsRoute } from "./sessions";

export function createMeRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const profile = createMeProfileService(runtime.db, runtime.fieldCryptoKeyRing);
  const preferences = createMePreferencesService(runtime.db);

  const getCurrentSessionRoute = createRoute({
    method: "get",
    path: "/api/me",
    tags: ["Auth"],
    summary: "Get current authenticated User, Session, and Authorization Snapshot",
    middleware: runtime.protect(),
    responses: {
      200: jsonResponse(
        "Authenticated User, Session, and effective Authorization Snapshot",
        meResponseSchema,
      ),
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
      body: requiredJsonBody(updateMeProfileBodySchema),
    },
    responses: {
      200: jsonResponse("Updated profile", meResponseSchema),
      ...errorResponses(400, 401, 403, 404),
    },
  });

  router.openapi(updateProfileRoute, async (c) => {
    await profile.update(requireAuthContext(c).userId, c.req.valid("json"));
    return c.json(await getMe(c), 200);
  });

  const updatePreferencesRoute = createRoute({
    method: "patch",
    path: "/api/me/preferences",
    tags: ["Auth"],
    summary: "Update the current User's Locale and Time Zone",
    middleware: runtime.protect({
      blockImpersonation: true,
      audit: { action: "me:preferences:update" },
    }),
    request: {
      body: requiredJsonBody(updateMePreferencesBodySchema),
    },
    responses: {
      200: jsonResponse("Updated preferences", meResponseSchema),
      ...errorResponses(400, 401, 403, 404),
    },
  });

  router.openapi(updatePreferencesRoute, async (c) => {
    const translate = createApiTranslator(getRequestPreferences(c).locale);
    await preferences.update(
      requireAuthContext(c).userId,
      c.req.valid("json"),
      translate("preferences.userNotFound"),
    );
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
      body: requiredJsonBody(changePasswordSchema),
    },
    responses: {
      200: jsonResponse("Password changed", sessionRevocationResponseSchema),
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
