import { createRoute, z } from "@hono/zod-openapi";

import {
  appendSetCookies,
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
  resolveRequestClientIp,
} from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { createAuditMiddlewareFactory } from "../../middlewares/audit";
import { requireAuthContext } from "../../middlewares/auth";
import { mfaCurrentPasswordBodySchema } from "../sessions/mfa/schema";
import { providerIdSchema } from "./providers";

const provider = z.object({ id: providerIdSchema, name: z.string() });
const providerParam = z.object({ provider: providerIdSchema });
const identityParam = z.object({ identityId: z.uuid() });
const list = createRoute({
  method: "get",
  path: "/api/auth/sso/providers",
  tags: ["SSO"],
  responses: {
    200: jsonResponse("Enabled Identity Providers", z.array(provider)),
    ...errorResponses(429),
  },
});
const account = createRoute({
  method: "get",
  path: "/api/me/identities",
  tags: ["SSO"],
  responses: {
    200: jsonResponse(
      "External identity bindings",
      z
        .object({
          hasPassword: z.boolean(),
          recentSso: z.boolean(),
          providers: z.array(provider),
          identities: z.array(
            z.object({
              id: z.uuid(),
              provider: providerIdSchema,
              enabled: z.boolean(),
              createdAt: z.iso.datetime(),
            }),
          ),
        })
        .openapi("AccountIdentities"),
    ),
    ...errorResponses(401, 403, 429),
  },
});
const authorization = z.object({ authorizationUrl: z.url() });
const startResponses = {
  200: jsonResponse("Continue in the browser at the Identity Provider", authorization),
  ...errorResponses(400, 401, 403, 404, 429, 503),
};
const login = createRoute({
  method: "post",
  path: "/api/auth/sso/{provider}/start",
  tags: ["SSO"],
  request: { params: providerParam },
  responses: startResponses,
});
const bind = createRoute({
  method: "post",
  path: "/api/me/identities/{provider}/bind",
  tags: ["SSO"],
  request: { params: providerParam, body: requiredJsonBody(mfaCurrentPasswordBodySchema) },
  responses: startResponses,
});
const reauthenticate = createRoute({
  method: "post",
  path: "/api/me/identities/{provider}/reauthenticate",
  tags: ["SSO"],
  request: {
    params: providerParam,
    body: requiredJsonBody(z.strictObject({ fromSetup: z.boolean() })),
  },
  responses: startResponses,
});
const unlink = createRoute({
  method: "post",
  path: "/api/me/identities/{identityId}/unlink",
  tags: ["SSO"],
  request: { params: identityParam, body: requiredJsonBody(mfaCurrentPasswordBodySchema) },
  responses: {
    200: jsonResponse("Identity unlinked", z.object({ unlinked: z.literal(true) })),
    ...errorResponses(400, 401, 403, 404, 409, 429),
  },
});
const callback = createRoute({
  method: "get",
  path: "/api/auth/sso/{provider}/callback",
  tags: ["SSO"],
  request: { params: providerParam, query: z.object({ state: z.string().length(43) }) },
  responses: {
    302: {
      description: "Continue to Admin or complete MFA",
      headers: { Location: { schema: { type: "string" } } },
    },
    ...errorResponses(400, 401, 403, 404, 409, 429, 503),
  },
});

export const ssoRouteContracts = [list, account, login, bind, reauthenticate, unlink, callback];

export function createSsoRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const sessionOnly = {
    cookieOnly: true,
    blockImpersonation: true,
    rateTier: "sensitive",
  } as const;
  const sso = runtime.sso;
  router.openapi({ ...list, middleware: [runtime.publicRateLimit] }, (c) =>
    c.json(sso.listProviders(), 200),
  );

  router.openapi(
    { ...account, middleware: runtime.protect({ ...sessionOnly, allowMfaSetup: true }) },
    async (c) => c.json(await sso.account(requireAuthContext(c)), 200),
  );

  router.openapi(
    { ...login, middleware: [runtime.checkSessionOrigin, runtime.loginRateLimit] },
    async (c) => {
      const { authorizationUrl, setCookie } = await sso.startLogin(c.req.valid("param").provider);
      c.header("Cache-Control", "no-store");
      appendSetCookies(c, [setCookie]);
      return c.json({ authorizationUrl }, 200);
    },
  );

  router.openapi({ ...bind, middleware: runtime.protect(sessionOnly) }, async (c) => {
    const { authorizationUrl, setCookie } = await sso.startBinding(
      c.req.valid("param").provider,
      requireAuthContext(c),
      c.req.valid("json").currentPassword,
    );
    c.header("Cache-Control", "no-store");
    appendSetCookies(c, [setCookie]);
    return c.json({ authorizationUrl }, 200);
  });

  router.openapi(
    {
      ...reauthenticate,
      middleware: runtime.protect({ ...sessionOnly, allowMfaSetup: true }),
    },
    async (c) => {
      const { authorizationUrl, setCookie } = await sso.startReauthentication(
        c.req.valid("param").provider,
        requireAuthContext(c),
        c.req.valid("json").fromSetup,
      );
      c.header("Cache-Control", "no-store");
      appendSetCookies(c, [setCookie]);
      return c.json({ authorizationUrl }, 200);
    },
  );

  router.openapi(
    {
      ...unlink,
      middleware: runtime.protect({
        ...sessionOnly,
        audit: { action: "auth:sso:unlink", failClosedRequestFields: ["currentPassword"] },
      }),
    },
    async (c) =>
      c.json(
        await sso.unlink(
          requireAuthContext(c),
          c.req.valid("param").identityId,
          c.req.valid("json").currentPassword,
        ),
        200,
      ),
  );

  const auditCallback = createAuditMiddlewareFactory({ db: runtime.db })("auth:sso:callback");
  router.openapi(
    { ...callback, middleware: [runtime.loginRateLimit, auditCallback] },
    async (c) => {
      c.header("Cache-Control", "no-store");
      c.header("Referrer-Policy", "no-referrer");
      const result = await sso.callback(
        c.req.valid("param").provider,
        new URL(c.req.url).searchParams,
        c.req.raw.headers,
        {
          ip: resolveRequestClientIp(c),
          userAgent: c.req.header("user-agent") ?? null,
        },
      );
      appendSetCookies(c, result.setCookies);
      return c.redirect(result.location, 302);
    },
  );
  return router;
}
