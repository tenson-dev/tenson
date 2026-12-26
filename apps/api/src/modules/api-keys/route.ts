import { createRoute, z } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthzContext } from "../../middlewares/auth";
import { userIdParamSchema } from "../users/schema";

const permission = z.string().trim().min(1).max(160);
const key = z
  .object({
    id: z.uuid(),
    name: z.string(),
    prefix: z.string(),
    permissions: z.array(permission),
    expiresAt: z.iso.datetime(),
    createdAt: z.iso.datetime(),
    lastUsedAt: z.iso.datetime().nullable(),
    lastUsedIp: z.string().nullable(),
    revokedAt: z.iso.datetime().nullable(),
  })
  .openapi("ApiKey");
const list = z.object({ items: z.array(key), grantablePermissions: z.array(permission) });
const input = z
  .strictObject({
    name: z.string().trim().min(1).max(80),
    permissions: z.array(permission).min(1).max(256),
    expiresAt: z.iso.datetime(),
  })
  .openapi("CreateApiKeyBody");
const keyId = z.object({ keyId: z.uuid() });
const config = {
  tags: ["API Keys"],
  responses: {
    200: jsonResponse("API keys owned by the User", list),
    ...errorResponses(401, 403, 404),
  },
};
const createResponses = {
  201: jsonResponse("API key with its one-time credential", key.extend({ token: z.string() })),
  ...errorResponses(400, 401, 403, 404, 429),
};
const revokeResponses = {
  200: jsonResponse("Revoked API key", key),
  ...errorResponses(400, 401, 403, 404, 429),
};

const listPersonal = createRoute({ ...config, method: "get", path: "/api/me/api-keys" });
const createPersonal = createRoute({
  tags: config.tags,
  method: "post",
  path: "/api/me/api-keys",
  request: { body: requiredJsonBody(input) },
  responses: createResponses,
});
const revokePersonal = createRoute({
  tags: config.tags,
  method: "delete",
  path: "/api/me/api-keys/{keyId}",
  request: { params: keyId },
  responses: revokeResponses,
});
const listService = createRoute({
  ...config,
  method: "get",
  path: "/api/users/{id}/api-keys",
  request: { params: userIdParamSchema },
});
const createService = createRoute({
  tags: config.tags,
  method: "post",
  path: "/api/users/{id}/api-keys",
  request: { params: userIdParamSchema, body: requiredJsonBody(input) },
  responses: createResponses,
});
const revokeService = createRoute({
  tags: config.tags,
  method: "delete",
  path: "/api/users/{id}/api-keys/{keyId}",
  request: { params: userIdParamSchema.extend(keyId.shape) },
  responses: revokeResponses,
});

export const apiKeyRouteContracts = [
  listPersonal,
  createPersonal,
  revokePersonal,
  listService,
  createService,
  revokeService,
];

export function createApiKeyRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const base = { blockImpersonation: true, cookieOnly: true } as const;
  const delegate = { ...base, permission: PERMISSIONS.SYSTEM_USER_MANAGE_API_KEYS };
  const sensitive = { rateTier: "sensitive" } as const;
  const createAudit = { ...sensitive, audit: "auth:api-key:create" };
  const revokeAudit = { ...sensitive, audit: "auth:api-key:revoke" };
  const apiKeys = runtime.apiKeys;

  router.openapi({ ...listPersonal, middleware: runtime.protect(base) }, async (c) => {
    const actor = requireAuthzContext(c);
    return c.json(await apiKeys.list({ userId: actor.userId, delegate: false }, actor), 200);
  });
  router.openapi(
    { ...createPersonal, middleware: runtime.protect({ ...base, ...createAudit }) },
    async (c) => {
      const actor = requireAuthzContext(c);
      const result = await apiKeys.create(
        { userId: actor.userId, delegate: false },
        actor,
        c.req.valid("json"),
      );
      c.header("Cache-Control", "no-store");
      return c.json(result, 201);
    },
  );
  router.openapi(
    { ...revokePersonal, middleware: runtime.protect({ ...base, ...revokeAudit }) },
    async (c) => {
      const actor = requireAuthzContext(c);
      return c.json(
        await apiKeys.revoke(
          { userId: actor.userId, delegate: false },
          actor,
          c.req.valid("param").keyId,
        ),
        200,
      );
    },
  );
  router.openapi({ ...listService, middleware: runtime.protect(delegate) }, async (c) =>
    c.json(
      await apiKeys.list(
        { userId: c.req.valid("param").id, delegate: true },
        requireAuthzContext(c),
      ),
      200,
    ),
  );
  router.openapi(
    { ...createService, middleware: runtime.protect({ ...delegate, ...createAudit }) },
    async (c) => {
      const result = await apiKeys.create(
        { userId: c.req.valid("param").id, delegate: true },
        requireAuthzContext(c),
        c.req.valid("json"),
      );
      c.header("Cache-Control", "no-store");
      return c.json(result, 201);
    },
  );
  router.openapi(
    { ...revokeService, middleware: runtime.protect({ ...delegate, ...revokeAudit }) },
    async (c) => {
      const { id, keyId: targetId } = c.req.valid("param");
      return c.json(
        await apiKeys.revoke({ userId: id, delegate: true }, requireAuthzContext(c), targetId),
        200,
      );
    },
  );
  return router;
}
