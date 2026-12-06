import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@workspace/shared";

import { createOpenAPIApp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { setAuditDiff } from "../../middlewares/audit";
import { requireAuthzContext } from "../../middlewares/auth";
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

const PERMISSION_CATALOG_READ_PERMISSIONS = [
  PERMISSIONS.SYSTEM_ROLE_LIST,
  PERMISSIONS.SYSTEM_ROLE_CREATE,
  PERMISSIONS.SYSTEM_ROLE_UPDATE,
] as const;

const ROLE_LIST_READ_PERMISSIONS = [
  PERMISSIONS.SYSTEM_ROLE_LIST,
  PERMISSIONS.SYSTEM_USER_LIST,
  PERMISSIONS.SYSTEM_USER_CREATE,
  PERMISSIONS.SYSTEM_USER_UPDATE,
] as const;

export function createRolesRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createRoleService(runtime.db, runtime.authzService);

  const listPermissionsRoute = createRoute({
    method: "get",
    path: "/api/permissions",
    tags: ["Roles"],
    summary: "List read-only code-owned Permission catalog tree items",
    middleware: runtime.protect({ permission: PERMISSION_CATALOG_READ_PERMISSIONS, mode: "ANY" }),
    responses: {
      200: {
        description: "Permission catalog list",
        content: { "application/json": { schema: permissionListResponseSchema } },
      },
      ...errorResponses(401, 403),
    },
  });

  const listRolesRoute = createRoute({
    method: "get",
    path: "/api/roles",
    tags: ["Roles"],
    summary: "Paginated Role list with Permissions and Data Scope metadata",
    middleware: runtime.protect({ permission: ROLE_LIST_READ_PERMISSIONS, mode: "ANY" }),
    request: { query: roleListQuerySchema },
    responses: {
      200: {
        description: "Paginated Roles",
        content: { "application/json": { schema: roleListResponseSchema } },
      },
      ...errorResponses(401, 403),
    },
  });

  const getRoleRoute = createRoute({
    method: "get",
    path: "/api/roles/{id}",
    tags: ["Roles"],
    summary: "Get Role detail by ID",
    middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_ROLE_LIST }),
    request: { params: roleIdParamSchema },
    responses: {
      200: {
        description: "Role detail",
        content: { "application/json": { schema: roleItemSchema } },
      },
      ...errorResponses(401, 403, 404),
    },
  });

  const createRoleRoute = createRoute({
    method: "post",
    path: "/api/roles",
    tags: ["Roles"],
    summary: "Create a Role with Permissions and five-level Data Scope",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_ROLE_CREATE,
      audit: "system:role:create",
    }),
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
      ...errorResponses(400, 401, 403, 409),
    },
  });

  const updateRoleRoute = createRoute({
    method: "patch",
    path: "/api/roles/{id}",
    tags: ["Roles"],
    summary: "Update a Role and immediately invalidate affected Users' Authorization Snapshots",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_ROLE_UPDATE,
      audit: "system:role:update",
    }),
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
      ...errorResponses(400, 401, 403, 404),
    },
  });

  const deleteRoleRoute = createRoute({
    method: "delete",
    path: "/api/roles/{id}",
    tags: ["Roles"],
    summary: "Delete an unassigned non-built-in Role",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_ROLE_DELETE,
      audit: "system:role:delete",
    }),
    request: { params: roleIdParamSchema },
    responses: {
      200: {
        description: "Deleted Role",
        content: { "application/json": { schema: deleteRoleResponseSchema } },
      },
      ...errorResponses(401, 403, 404, 409),
    },
  });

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
    setAuditDiff(c, { before: null, after: created });
    return c.json(created, 201);
  });

  router.openapi(updateRoleRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const actor = requireAuthzContext(c);
    const updated = await service.update({ id, ...body }, actor, (diff) => setAuditDiff(c, diff));
    return c.json(updated, 200);
  });

  router.openapi(deleteRoleRoute, async (c) => {
    const { id } = c.req.valid("param");
    const actor = requireAuthzContext(c);
    const result = await service.remove(id, actor, (diff) => setAuditDiff(c, diff));
    return c.json(result, 200);
  });

  return router;
}
