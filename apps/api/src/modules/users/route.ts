import { createRoute } from "@hono/zod-openapi";
import type { AuthInstance } from "@workspace/auth/server";
import type { Database } from "@workspace/db";
import { PERMISSIONS } from "@workspace/shared";
import type { Pool } from "pg";

import { apiErrorResponseSchema, createOpenAPIApp } from "../../lib/openapi";
import {
  createAuthMiddleware,
  requireAuthContext,
  requireAuthzContext,
  toCurrentSessionDto,
} from "../../middlewares/auth";
import { requireMethodPermission, requirePermission } from "../../middlewares/permission";
import type { AuthzService } from "../authz/service";
import { currentSessionResponseSchema } from "../me/schema";
import {
  createUserBodySchema,
  deleteUserResponseSchema,
  resetUserPasswordBodySchema,
  resetUserPasswordResponseSchema,
  updateUserBodySchema,
  updateUserStatusBodySchema,
  userIdParamSchema,
  userItemSchema,
  userListQuerySchema,
  userListResponseSchema,
} from "./schema";
import { createUserService } from "./service";

const listUsersRoute = createRoute({
  method: "get",
  path: "/api/users",
  tags: ["Users"],
  summary: "Paginated User list filtered by Department subtree and five-level Data Scope",
  request: { query: userListQuerySchema },
  responses: {
    200: {
      description: "Paginated Users",
      content: { "application/json": { schema: userListResponseSchema } },
    },
    401: {
      description: "Unauthenticated",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    403: {
      description: "Forbidden",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
  },
});

const getUserRoute = createRoute({
  method: "get",
  path: "/api/users/{id}",
  tags: ["Users"],
  summary: "Get User detail within caller's Data Scope",
  request: { params: userIdParamSchema },
  responses: {
    200: {
      description: "User detail",
      content: { "application/json": { schema: userItemSchema } },
    },
    401: {
      description: "Unauthenticated",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    403: {
      description: "Forbidden or out of Data Scope",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    404: {
      description: "User not found",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
  },
});

const createUserRoute = createRoute({
  method: "post",
  path: "/api/users",
  tags: ["Users"],
  summary: "Create a User assigned to a required Department and Roles",
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: createUserBodySchema } },
    },
  },
  responses: {
    201: {
      description: "Created User",
      content: { "application/json": { schema: userItemSchema } },
    },
    400: {
      description: "Validation error",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    401: {
      description: "Unauthenticated",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    403: {
      description: "Forbidden, out of Data Scope, or escalation rejected",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    409: {
      description: "Duplicate username or email",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
  },
});

const updateUserRoute = createRoute({
  method: "patch",
  path: "/api/users/{id}",
  tags: ["Users"],
  summary:
    "Update User profile, transfer Department, or reassign Roles with immediate authz refresh",
  request: {
    params: userIdParamSchema,
    body: {
      required: true,
      content: { "application/json": { schema: updateUserBodySchema } },
    },
  },
  responses: {
    200: {
      description: "Updated User",
      content: { "application/json": { schema: userItemSchema } },
    },
    400: {
      description: "Validation error",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    401: {
      description: "Unauthenticated",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    403: {
      description: "Forbidden, out of Data Scope, or escalation rejected",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    404: {
      description: "User not found",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    409: {
      description: "Duplicate email",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
  },
});

const updateUserStatusRoute = createRoute({
  method: "post",
  path: "/api/users/{id}/status",
  tags: ["Users"],
  summary: "Enable or disable (ban) a User with zero-delay Session revocation",
  request: {
    params: userIdParamSchema,
    body: {
      required: true,
      content: { "application/json": { schema: updateUserStatusBodySchema } },
    },
  },
  responses: {
    200: {
      description: "Updated User status",
      content: { "application/json": { schema: userItemSchema } },
    },
    400: {
      description: "Invalid status change (e.g., banning self)",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    401: {
      description: "Unauthenticated",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    403: {
      description: "Forbidden or out of Data Scope",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    404: {
      description: "User not found",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
  },
});

const resetUserPasswordRoute = createRoute({
  method: "post",
  path: "/api/users/{id}/reset-password",
  tags: ["Users"],
  summary: "Reset a User's password via Better Auth server API",
  request: {
    params: userIdParamSchema,
    body: {
      required: true,
      content: { "application/json": { schema: resetUserPasswordBodySchema } },
    },
  },
  responses: {
    200: {
      description: "Password reset succeeded",
      content: { "application/json": { schema: resetUserPasswordResponseSchema } },
    },
    400: {
      description: "Validation error",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    401: {
      description: "Unauthenticated",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    403: {
      description: "Forbidden or out of Data Scope",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    404: {
      description: "User not found",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
  },
});

const impersonateUserRoute = createRoute({
  method: "post",
  path: "/api/users/{id}/impersonate",
  tags: ["Users"],
  summary: "Start an audited Impersonation Session as the target User",
  request: { params: userIdParamSchema },
  responses: {
    200: {
      description: "Impersonation Session started",
      content: { "application/json": { schema: currentSessionResponseSchema } },
    },
    400: {
      description: "Cannot impersonate self",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    401: {
      description: "Unauthenticated",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    403: {
      description:
        "Forbidden, out of Data Scope, nested impersonation, or target authority exceeded",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    404: {
      description: "User not found",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    409: {
      description: "Target User is disabled",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
  },
});

const deleteUserRoute = createRoute({
  method: "delete",
  path: "/api/users/{id}",
  tags: ["Users"],
  summary: "Delete a User within caller's Data Scope and immediately revoke Sessions",
  request: { params: userIdParamSchema },
  responses: {
    200: {
      description: "Deleted User",
      content: { "application/json": { schema: deleteUserResponseSchema } },
    },
    400: {
      description: "Cannot delete self",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    401: {
      description: "Unauthenticated",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    403: {
      description: "Forbidden, out of Data Scope, or target authority exceeded",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    404: {
      description: "User not found",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
  },
});

export function createUsersRoute(
  auth: AuthInstance,
  pool: Pool,
  db: Database,
  authzService: AuthzService,
) {
  const router = createOpenAPIApp();
  const authMiddleware = createAuthMiddleware({ auth, pool, authzService });
  const service = createUserService(db, pool, auth, authzService);

  router.use("/api/users", authMiddleware);
  router.use("/api/users/*", authMiddleware);

  router.use(
    "/api/users",
    requireMethodPermission({
      GET: { required: PERMISSIONS.SYSTEM_USER_LIST },
      POST: { required: PERMISSIONS.SYSTEM_USER_CREATE },
    }),
  );

  router.use(
    "/api/users/:id",
    requireMethodPermission({
      GET: { required: PERMISSIONS.SYSTEM_USER_LIST },
      PATCH: { required: PERMISSIONS.SYSTEM_USER_UPDATE },
      DELETE: { required: PERMISSIONS.SYSTEM_USER_DELETE },
    }),
  );

  router.use("/api/users/:id/status", requirePermission(PERMISSIONS.SYSTEM_USER_UPDATE));
  router.use(
    "/api/users/:id/reset-password",
    requirePermission(PERMISSIONS.SYSTEM_USER_RESET_PASSWORD),
  );
  router.use("/api/users/:id/impersonate", requirePermission(PERMISSIONS.SYSTEM_USER_IMPERSONATE));

  router.openapi(listUsersRoute, async (c) => {
    const query = c.req.valid("query");
    const actor = requireAuthzContext(c);
    const result = await service.list(query, actor);
    return c.json(result, 200);
  });

  router.openapi(getUserRoute, async (c) => {
    const { id } = c.req.valid("param");
    const actor = requireAuthzContext(c);
    const user = await service.getById(id, actor);
    return c.json(user, 200);
  });

  router.openapi(createUserRoute, async (c) => {
    const body = c.req.valid("json");
    const actor = requireAuthzContext(c);
    const created = await service.create(body, actor);
    return c.json(created, 201);
  });

  router.openapi(updateUserRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const actor = requireAuthzContext(c);
    const updated = await service.update({ id, ...body }, actor);
    return c.json(updated, 200);
  });

  router.openapi(updateUserStatusRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const actor = requireAuthzContext(c);
    const updated = await service.updateStatus({ id, ...body, headers: c.req.raw.headers }, actor);
    return c.json(updated, 200);
  });

  router.openapi(resetUserPasswordRoute, async (c) => {
    const { id } = c.req.valid("param");
    const { newPassword } = c.req.valid("json");
    const actor = requireAuthzContext(c);
    const result = await service.resetPassword(
      { id, newPassword, headers: c.req.raw.headers },
      actor,
    );
    return c.json(result, 200);
  });

  router.openapi(impersonateUserRoute, async (c) => {
    const { id } = c.req.valid("param");
    const authCtx = requireAuthContext(c);
    const actor = requireAuthzContext(c);
    const impersonated = await service.impersonate(
      {
        targetId: id,
        headers: c.req.raw.headers,
        currentImpersonatedBy: authCtx.impersonatedBy,
      },
      actor,
    );
    for (const cookie of impersonated.setCookies) {
      c.header("Set-Cookie", cookie, { append: true });
    }
    return c.json(toCurrentSessionDto(impersonated), 200);
  });

  router.openapi(deleteUserRoute, async (c) => {
    const { id } = c.req.valid("param");
    const actor = requireAuthzContext(c);
    const result = await service.remove({ targetId: id, headers: c.req.raw.headers }, actor);
    return c.json(result, 200);
  });

  return router;
}
