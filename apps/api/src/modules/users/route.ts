import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import {
  errorResponses,
  appendSetCookies,
  createOpenAPIApp,
  jsonResponse,
  requiredJsonBody,
  resolveRequestClientIp,
} from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { recordAuditDiff } from "../../middlewares/audit";
import { requireAuthContext, requireAuthzContext } from "../../middlewares/auth";
import { currentSessionResponseSchema, toCurrentSessionDto } from "../sessions/schema";
import { createUserCreation } from "./creation";
import {
  batchUserStatusBodySchema,
  batchUserStatusResponseSchema,
  createUserBodySchema,
  createServiceAccountBodySchema,
  deleteUserResponseSchema,
  resetUserPasswordBodySchema,
  resetUserPasswordResponseSchema,
  updateUserBodySchema,
  updateUserStatusBodySchema,
  userIdParamSchema,
  type UserItemDto,
  userItemSchema,
  userListQuerySchema,
  userListResponseSchema,
  userPhoneRevealResponseSchema,
} from "./schema";
import { createUserService } from "./service";

const listUsersRoute = createRoute({
  method: "get",
  path: "/api/users",
  tags: ["Users"],
  summary: "List users",
  description: "Paginated User list filtered by Department subtree and five-level Data Scope",
  request: { query: userListQuerySchema },
  responses: {
    200: jsonResponse("Paginated Users", userListResponseSchema),
    ...errorResponses(400, 401, 403),
  },
});

const getUserRoute = createRoute({
  method: "get",
  path: "/api/users/{id}",
  tags: ["Users"],
  summary: "Get user",
  description: "Get User detail within caller's Data Scope",
  request: { params: userIdParamSchema },
  responses: {
    200: jsonResponse("User detail", userItemSchema),
    ...errorResponses(401, 403, 404),
  },
});

const getUserPhoneRoute = createRoute({
  method: "get",
  path: "/api/users/{id}/phone",
  tags: ["Users"],
  summary: "Reveal user phone",
  description: "Reveal decrypted plaintext phone for a User within Data Scope (audited)",
  request: { params: userIdParamSchema },
  responses: {
    200: jsonResponse("Decrypted User phone", userPhoneRevealResponseSchema),
    ...errorResponses(401, 403, 404),
  },
});

const createUserRoute = createRoute({
  method: "post",
  path: "/api/users",
  tags: ["Users"],
  summary: "Create user",
  description: "Create a User assigned to a required Department and Roles",
  request: {
    body: requiredJsonBody(createUserBodySchema),
  },
  responses: {
    201: jsonResponse("Created User", userItemSchema),
    ...errorResponses(400, 401, 403, 409),
  },
});

const createServiceAccountRoute = createRoute({
  ...createUserRoute,
  path: "/api/service-accounts",
  summary: "Create service account",
  description: "Create a non-interactive Service Account",
  request: { body: requiredJsonBody(createServiceAccountBodySchema) },
});

const updateUserRoute = createRoute({
  method: "patch",
  path: "/api/users/{id}",
  tags: ["Users"],
  summary: "Update user",
  description:
    "Update User profile, transfer Department, or reassign Roles with immediate authz refresh",
  request: {
    params: userIdParamSchema,
    body: requiredJsonBody(updateUserBodySchema),
  },
  responses: {
    200: jsonResponse("Updated User", userItemSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const updateUserStatusRoute = createRoute({
  method: "post",
  path: "/api/users/{id}/status",
  tags: ["Users"],
  summary: "Update user status",
  description: "Enable or disable (ban) a User with zero-delay Session revocation",
  request: {
    params: userIdParamSchema,
    body: requiredJsonBody(updateUserStatusBodySchema),
  },
  responses: {
    200: jsonResponse("Updated User status", userItemSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const batchUserStatusRoute = createRoute({
  method: "post",
  path: "/api/users/status",
  tags: ["Users"],
  summary: "Batch update user status",
  description: "Atomically enable or disable selected Users and revoke disabled Users' Sessions",
  request: { body: requiredJsonBody(batchUserStatusBodySchema) },
  responses: {
    200: jsonResponse("Number of Users whose status changed", batchUserStatusResponseSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const resetUserPasswordRoute = createRoute({
  method: "post",
  path: "/api/users/{id}/reset-password",
  tags: ["Users"],
  summary: "Reset user password",
  description: "Reset a User's password and revoke their Sessions",
  request: {
    params: userIdParamSchema,
    body: requiredJsonBody(resetUserPasswordBodySchema),
  },
  responses: {
    200: jsonResponse("Password reset succeeded", resetUserPasswordResponseSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const resetUserMfaRoute = createRoute({
  method: "post",
  path: "/api/users/{id}/reset-mfa",
  tags: ["Users"],
  summary: "Reset user MFA",
  description: "Reset a User's MFA factors and Recovery Codes and revoke active Sessions",
  request: { params: userIdParamSchema },
  responses: {
    200: jsonResponse("MFA reset succeeded", resetUserPasswordResponseSchema),
    ...errorResponses(400, 401, 403, 404, 429),
  },
});

const unlockUserLoginRoute = createRoute({
  method: "post",
  path: "/api/users/{id}/unlock-login",
  tags: ["Users"],
  summary: "Unlock user login",
  description: "Clear a User's temporary login lock",
  request: { params: userIdParamSchema },
  responses: {
    200: jsonResponse("Login lock cleared", resetUserPasswordResponseSchema),
    ...errorResponses(401, 403, 404, 429),
  },
});

const impersonateUserRoute = createRoute({
  method: "post",
  path: "/api/users/{id}/impersonate",
  tags: ["Users"],
  summary: "Impersonate user",
  description: "Start an audited Impersonation Session as the target User",
  request: { params: userIdParamSchema },
  responses: {
    200: jsonResponse("Impersonation Session started", currentSessionResponseSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const deleteUserRoute = createRoute({
  method: "delete",
  path: "/api/users/{id}",
  tags: ["Users"],
  summary: "Delete user",
  description: "Delete a User within caller's Data Scope and immediately revoke Sessions",
  request: { params: userIdParamSchema },
  responses: {
    200: jsonResponse("Deleted User", deleteUserResponseSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

export const usersRouteContracts = [
  listUsersRoute,
  getUserRoute,
  getUserPhoneRoute,
  createUserRoute,
  createServiceAccountRoute,
  updateUserRoute,
  updateUserStatusRoute,
  batchUserStatusRoute,
  resetUserPasswordRoute,
  resetUserMfaRoute,
  unlockUserLoginRoute,
  impersonateUserRoute,
  deleteUserRoute,
];

export function createUsersRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const createUsers = createUserCreation(runtime.authzService, runtime.fieldCryptoKeyRing);
  const service = createUserService(
    runtime.db,
    runtime.authzService,
    runtime.sessionGovernance,
    runtime.fieldCryptoKeyRing,
    runtime.settings,
    createUsers,
  );
  function publishCreated({ id, username, name, deptId }: UserItemDto) {
    return runtime.domainEventBus.publish("user.created", { id, username, name, deptId });
  }
  router.openapi(
    {
      ...listUsersRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_USER_LIST }),
    },
    async (c) => {
      const query = c.req.valid("query");
      const actor = requireAuthzContext(c);
      const result = await service.list(query, actor);
      return c.json(result, 200);
    },
  );

  router.openapi(
    { ...getUserRoute, middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_USER_LIST }) },
    async (c) => {
      const { id } = c.req.valid("param");
      const actor = requireAuthzContext(c);
      const user = await service.getById(id, actor);
      return c.json(user, 200);
    },
  );

  router.openapi(
    {
      ...getUserPhoneRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_USER_VIEW_PHONE,
        rateTier: "sensitive",
        audit: "system:user:view-phone",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const actor = requireAuthzContext(c);
      const revealed = await service.revealPhone(id, actor);
      recordAuditDiff({
        meta: {
          targetUserId: revealed.id,
          phoneMasked: revealed.phoneMasked,
        },
      });
      return c.json(revealed, 200);
    },
  );

  router.openapi(
    {
      ...createUserRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_USER_CREATE,
        audit: "system:user:create",
      }),
    },
    async (c) => {
      const body = c.req.valid("json");
      const actor = requireAuthzContext(c);
      const created = await service.create(body, actor);
      await publishCreated(created);
      return c.json(created, 201);
    },
  );

  router.openapi(
    {
      ...createServiceAccountRoute,
      middleware: runtime.protect({
        permission: [PERMISSIONS.SYSTEM_USER_CREATE, PERMISSIONS.SYSTEM_USER_MANAGE_API_KEYS],
        cookieOnly: true,
        blockImpersonation: true,
        audit: "system:user:create-service-account",
      }),
    },
    async (c) => {
      const created = await service.create(
        { ...c.req.valid("json"), password: null },
        requireAuthzContext(c),
      );
      await publishCreated(created);
      return c.json(created, 201);
    },
  );

  router.openapi(
    {
      ...updateUserRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_USER_UPDATE,
        audit: "system:user:update",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const body = c.req.valid("json");
      const actor = requireAuthzContext(c);
      const updated = await service.update({ id, ...body }, actor);
      await runtime.domainEventBus.publish("user.updated", {
        id: updated.id,
        username: updated.username,
        name: updated.name,
        deptId: updated.deptId,
      });
      return c.json(updated, 200);
    },
  );

  const statusMiddleware = runtime.protect({
    permission: PERMISSIONS.SYSTEM_USER_UPDATE,
    audit: "system:user:status",
  });
  router.openapi({ ...batchUserStatusRoute, middleware: statusMiddleware }, async (c) => {
    const body = c.req.valid("json");
    const changed = await service.batchUpdateStatus(body, requireAuthzContext(c));
    for (const user of changed) await runtime.domainEventBus.publish("user.status_changed", user);
    return c.json({ updatedCount: changed.length }, 200);
  });

  router.openapi({ ...updateUserStatusRoute, middleware: statusMiddleware }, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const actor = requireAuthzContext(c);
    const updated = await service.updateStatus({ id, ...body }, actor);
    await runtime.domainEventBus.publish("user.status_changed", {
      id: updated.id,
      username: updated.username,
      banned: updated.banned,
    });
    return c.json(updated, 200);
  });

  router.openapi(
    {
      ...resetUserPasswordRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_USER_RESET_PASSWORD,
        rateTier: "sensitive",
        audit: "system:user:reset-password",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const { newPassword, mustChangePassword } = c.req.valid("json");
      const actor = requireAuthzContext(c);
      const result = await service.resetPassword({ id, newPassword, mustChangePassword }, actor);
      return c.json(result, 200);
    },
  );

  router.openapi(
    {
      ...resetUserMfaRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_USER_RESET_MFA,
        blockImpersonation: true,
        rateTier: "sensitive",
        audit: "system:user:reset-mfa",
      }),
    },
    async (c) => {
      const result = await service.resetMfa(c.req.valid("param").id, requireAuthzContext(c));
      return c.json(result, 200);
    },
  );

  router.openapi(
    {
      ...unlockUserLoginRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_USER_RESET_PASSWORD,
        blockImpersonation: true,
        rateTier: "sensitive",
        audit: "system:user:unlock-login",
      }),
    },
    async (c) => {
      await service.unlockLogin(c.req.valid("param").id, requireAuthzContext(c));
      return c.json({ success: true }, 200);
    },
  );

  router.openapi(
    {
      ...impersonateUserRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_USER_IMPERSONATE,
        cookieOnly: true,
        rateTier: "sensitive",
        audit: "system:user:impersonate",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const authCtx = requireAuthContext(c);
      const actor = requireAuthzContext(c);
      const impersonated = await service.impersonate(
        {
          targetId: id,
          actorSession: authCtx,
          ipAddress: resolveRequestClientIp(c),
          userAgent: c.req.header("user-agent") ?? null,
        },
        actor,
      );
      const sessionDto = toCurrentSessionDto(impersonated);
      appendSetCookies(c, impersonated.setCookies);
      return c.json(sessionDto, 200);
    },
  );

  router.openapi(
    {
      ...deleteUserRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_USER_DELETE,
        audit: "system:user:delete",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const actor = requireAuthzContext(c);
      const result = await service.remove({ targetId: id }, actor);
      await runtime.domainEventBus.publish("user.deleted", { id: result.id });
      return c.json(result, 200);
    },
  );

  return router;
}
