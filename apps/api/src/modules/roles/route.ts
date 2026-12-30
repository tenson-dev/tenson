import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import {
  errorResponses,
  createOpenAPIApp,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthzContext } from "../../middlewares/auth";
import {
  createRoleBodySchema,
  deleteRoleResponseSchema,
  permissionListResponseSchema,
  roleIdParamSchema,
  roleItemSchema,
  roleOptionsResponseSchema,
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

const ROLE_OPTIONS_READ_PERMISSIONS = [
  ...ROLE_LIST_READ_PERMISSIONS,
  PERMISSIONS.SYSTEM_SETTING_READ,
  PERMISSIONS.SYSTEM_SETTING_UPDATE,
] as const;

const listPermissionsRoute = createRoute({
  method: "get",
  path: "/api/permissions",
  tags: ["Roles"],
  summary: "List permissions",
  description: "List read-only code-owned Permission catalog tree items",
  responses: {
    200: jsonResponse("Permission catalog list", permissionListResponseSchema),
    ...errorResponses(401, 403),
  },
});

const listRolesRoute = createRoute({
  method: "get",
  path: "/api/roles",
  tags: ["Roles"],
  summary: "List roles",
  description: "Paginated Role list with Permissions and Data Scope metadata",
  request: { query: roleListQuerySchema },
  responses: {
    200: jsonResponse("Paginated Roles", roleListResponseSchema),
    ...errorResponses(401, 403),
  },
});

const listRoleOptionsRoute = createRoute({
  method: "get",
  path: "/api/roles/options",
  tags: ["Roles"],
  summary: "List role options",
  description: "List Role options without pagination",
  responses: {
    200: jsonResponse("Selectable items", roleOptionsResponseSchema),
    ...errorResponses(401, 403),
  },
});

const getRoleRoute = createRoute({
  method: "get",
  path: "/api/roles/{id}",
  tags: ["Roles"],
  summary: "Get role",
  request: { params: roleIdParamSchema },
  responses: {
    200: jsonResponse("Role detail", roleItemSchema),
    ...errorResponses(401, 403, 404),
  },
});

const createRoleRoute = createRoute({
  method: "post",
  path: "/api/roles",
  tags: ["Roles"],
  summary: "Create role",
  description: "Create a Role with Permissions and five-level Data Scope",
  request: {
    body: requiredJsonBody(createRoleBodySchema),
  },
  responses: {
    201: jsonResponse("Created Role", roleItemSchema),
    ...errorResponses(400, 401, 403, 409),
  },
});

const updateRoleRoute = createRoute({
  method: "patch",
  path: "/api/roles/{id}",
  tags: ["Roles"],
  summary: "Update role",
  description: "Update a Role and immediately invalidate affected Users' Authorization Snapshots",
  request: {
    params: roleIdParamSchema,
    body: requiredJsonBody(updateRoleBodySchema),
  },
  responses: {
    200: jsonResponse("Updated Role", roleItemSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const deleteRoleRoute = createRoute({
  method: "delete",
  path: "/api/roles/{id}",
  tags: ["Roles"],
  summary: "Delete role",
  description: "Delete an unassigned non-built-in Role",
  request: { params: roleIdParamSchema },
  responses: {
    200: jsonResponse("Deleted Role", deleteRoleResponseSchema),
    ...errorResponses(401, 403, 404, 409),
  },
});

export const rolesRouteContracts = [
  listPermissionsRoute,
  listRolesRoute,
  listRoleOptionsRoute,
  getRoleRoute,
  createRoleRoute,
  updateRoleRoute,
  deleteRoleRoute,
];

export function createRolesRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createRoleService(runtime.db, runtime.authzService);

  router.openapi(
    {
      ...listPermissionsRoute,
      middleware: runtime.protect({ permission: PERMISSION_CATALOG_READ_PERMISSIONS, mode: "ANY" }),
    },
    async (c) => {
      const items = await service.listPermissions();
      return c.json({ items }, 200);
    },
  );

  router.openapi(
    {
      ...listRolesRoute,
      middleware: runtime.protect({ permission: ROLE_LIST_READ_PERMISSIONS, mode: "ANY" }),
    },
    async (c) => {
      const query = c.req.valid("query");
      const result = await service.list(query, requireAuthzContext(c));
      return c.json(result, 200);
    },
  );

  router.openapi(
    {
      ...listRoleOptionsRoute,
      middleware: runtime.protect({ permission: ROLE_OPTIONS_READ_PERMISSIONS, mode: "ANY" }),
    },
    async (c) => c.json(await service.listOptions(requireAuthzContext(c)), 200),
  );

  router.openapi(
    { ...getRoleRoute, middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_ROLE_LIST }) },
    async (c) => {
      const { id } = c.req.valid("param");
      const role = await service.get(id, requireAuthzContext(c));
      return c.json(role, 200);
    },
  );

  router.openapi(
    {
      ...createRoleRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_ROLE_CREATE,
        audit: "system:role:create",
      }),
    },
    async (c) => {
      const body = c.req.valid("json");
      const actor = requireAuthzContext(c);
      const created = await service.create(body, actor);
      await runtime.domainEventBus.publish("role.created", {
        id: created.id,
        code: created.code,
        name: created.name,
      });
      return c.json(created, 201);
    },
  );

  router.openapi(
    {
      ...updateRoleRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_ROLE_UPDATE,
        audit: "system:role:update",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const body = c.req.valid("json");
      const actor = requireAuthzContext(c);
      const updated = await service.update({ id, ...body }, actor);
      await runtime.domainEventBus.publish("role.updated", {
        id: updated.id,
        code: updated.code,
        name: updated.name,
      });
      return c.json(updated, 200);
    },
  );

  router.openapi(
    {
      ...deleteRoleRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_ROLE_DELETE,
        audit: "system:role:delete",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const actor = requireAuthzContext(c);
      const result = await service.remove(id, actor);
      await runtime.domainEventBus.publish("role.deleted", { id: result.id });
      return c.json(result, 200);
    },
  );

  return router;
}
