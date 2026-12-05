import { createRoute } from "@hono/zod-openapi";
import type { AuthInstance } from "@workspace/auth/server";
import type { Database } from "@workspace/db";
import { PERMISSIONS } from "@workspace/shared";
import type { Pool } from "pg";

import { apiErrorResponseSchema, createOpenAPIApp } from "../../lib/openapi";
import { createAuthMiddleware, requireAuthzContext } from "../../middlewares/auth";
import { requireMethodPermission, requirePermission } from "../../middlewares/permission";
import type { AuthzService } from "../authz/service";
import {
  createRoleBodySchema,
  deleteRoleResponseSchema,
  permissionListResponseSchema,
  roleIdParamSchema,
  roleItemSchema,
  roleListQuerySchema,
  roleListResponseSchema,
  updateRoleBodySchema,
} from "./schema";
import { createRoleService } from "./service";

const listPermissionsRoute = createRoute({
  method: "get",
  path: "/api/permissions",
  tags: ["Roles"],
  summary: "List read-only code-owned Permission catalog tree items",
  responses: {
    200: {
      description: "Permission catalog list",
      content: { "application/json": { schema: permissionListResponseSchema } },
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

const listRolesRoute = createRoute({
  method: "get",
  path: "/api/roles",
  tags: ["Roles"],
  summary: "Paginated Role list with Permissions and Data Scope metadata",
  request: { query: roleListQuerySchema },
  responses: {
    200: {
      description: "Paginated Roles",
      content: { "application/json": { schema: roleListResponseSchema } },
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

const getRoleRoute = createRoute({
  method: "get",
  path: "/api/roles/{id}",
  tags: ["Roles"],
  summary: "Get Role detail by ID",
  request: { params: roleIdParamSchema },
  responses: {
    200: {
      description: "Role detail",
      content: { "application/json": { schema: roleItemSchema } },
    },
    401: {
      description: "Unauthenticated",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    403: {
      description: "Forbidden",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    404: {
      description: "Role not found",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
  },
});

const createRoleRoute = createRoute({
  method: "post",
  path: "/api/roles",
  tags: ["Roles"],
  summary: "Create a Role with Permissions and five-level Data Scope",
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: createRoleBodySchema } },
    },
  },
  responses: {
    201: {
      description: "Created Role",
      content: { "application/json": { schema: roleItemSchema } },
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
      description: "Forbidden or escalation attempt rejected",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    409: {
      description: "Duplicate Role code",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
  },
});

const updateRoleRoute = createRoute({
  method: "patch",
  path: "/api/roles/{id}",
  tags: ["Roles"],
  summary: "Update a Role and immediately invalidate affected Users' Authorization Snapshots",
  request: {
    params: roleIdParamSchema,
    body: {
      required: true,
      content: { "application/json": { schema: updateRoleBodySchema } },
    },
  },
  responses: {
    200: {
      description: "Updated Role",
      content: { "application/json": { schema: roleItemSchema } },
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
      description: "Forbidden or escalation attempt rejected",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    404: {
      description: "Role not found",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
  },
});

const deleteRoleRoute = createRoute({
  method: "delete",
  path: "/api/roles/{id}",
  tags: ["Roles"],
  summary: "Delete an unassigned non-built-in Role",
  request: { params: roleIdParamSchema },
  responses: {
    200: {
      description: "Deleted Role",
      content: { "application/json": { schema: deleteRoleResponseSchema } },
    },
    401: {
      description: "Unauthenticated",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    403: {
      description: "Forbidden",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    404: {
      description: "Role not found",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    409: {
      description: "Role is still assigned to Users",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
  },
});

export function createRolesRoute(
  auth: AuthInstance,
  pool: Pool,
  db: Database,
  authzService: AuthzService,
) {
  const router = createOpenAPIApp();
  const authMiddleware = createAuthMiddleware({ auth, pool, authzService });
  const service = createRoleService(db, authzService);

  router.use("/api/permissions", authMiddleware);
  router.use(
    "/api/permissions",
    requirePermission(
      [
        PERMISSIONS.SYSTEM_ROLE_LIST,
        PERMISSIONS.SYSTEM_ROLE_CREATE,
        PERMISSIONS.SYSTEM_ROLE_UPDATE,
      ],
      "ANY",
    ),
  );

  router.use("/api/roles", authMiddleware);
  router.use("/api/roles/*", authMiddleware);

  router.use(
    "/api/roles",
    requireMethodPermission({
      GET: {
        required: [
          PERMISSIONS.SYSTEM_ROLE_LIST,
          PERMISSIONS.SYSTEM_USER_LIST,
          PERMISSIONS.SYSTEM_USER_CREATE,
          PERMISSIONS.SYSTEM_USER_UPDATE,
        ],
        mode: "ANY",
      },
      POST: { required: PERMISSIONS.SYSTEM_ROLE_CREATE },
    }),
  );

  router.use(
    "/api/roles/:id",
    requireMethodPermission({
      GET: { required: PERMISSIONS.SYSTEM_ROLE_LIST },
      PATCH: { required: PERMISSIONS.SYSTEM_ROLE_UPDATE },
      DELETE: { required: PERMISSIONS.SYSTEM_ROLE_DELETE },
    }),
  );

  router.openapi(listPermissionsRoute, async (c) => {
    const items = await service.listPermissions();
    return c.json({ items }, 200);
  });

  router.openapi(listRolesRoute, async (c) => {
    const query = c.req.valid("query");
    const result = await service.list(query);
    return c.json(result, 200);
  });

  router.openapi(getRoleRoute, async (c) => {
    const { id } = c.req.valid("param");
    const role = await service.getById(id);
    return c.json(role, 200);
  });

  router.openapi(createRoleRoute, async (c) => {
    const body = c.req.valid("json");
    const actor = requireAuthzContext(c);
    const created = await service.create(body, actor);
    return c.json(created, 201);
  });

  router.openapi(updateRoleRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const actor = requireAuthzContext(c);
    const updated = await service.update({ id, ...body }, actor);
    return c.json(updated, 200);
  });

  router.openapi(deleteRoleRoute, async (c) => {
    const { id } = c.req.valid("param");
    const actor = requireAuthzContext(c);
    const result = await service.remove(id, actor);
    return c.json(result, 200);
  });

  return router;
}
