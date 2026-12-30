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
  createDepartmentBodySchema,
  deleteDepartmentResponseSchema,
  departmentIdParamSchema,
  departmentItemSchema,
  departmentListQuerySchema,
  departmentListResponseSchema,
  moveDepartmentBodySchema,
  updateDepartmentBodySchema,
} from "./schema";
import { createDepartmentService } from "./service";

const DEPARTMENT_TREE_READ_PERMISSIONS = [
  PERMISSIONS.SYSTEM_DEPT_LIST,
  PERMISSIONS.SYSTEM_AUTHZ_DIAGNOSE,
  PERMISSIONS.SYSTEM_ROLE_LIST,
  PERMISSIONS.SYSTEM_ROLE_CREATE,
  PERMISSIONS.SYSTEM_ROLE_UPDATE,
  PERMISSIONS.SYSTEM_USER_LIST,
  PERMISSIONS.SYSTEM_USER_CREATE,
  PERMISSIONS.SYSTEM_USER_UPDATE,
  PERMISSIONS.MONITOR_ONLINE_LIST,
] as const;

const listDepartmentsRoute = createRoute({
  method: "get",
  path: "/api/departments",
  tags: ["Departments"],
  summary: "List departments",
  description: "List Departments ordered for organization tree construction",
  request: { query: departmentListQuerySchema },
  responses: {
    200: jsonResponse("Department list", departmentListResponseSchema),
    ...errorResponses(401, 403),
  },
});

const createDepartmentRoute = createRoute({
  method: "post",
  path: "/api/departments",
  tags: ["Departments"],
  summary: "Create department",
  description: "Create a child Department with computed ltree path",
  request: {
    body: requiredJsonBody(createDepartmentBodySchema),
  },
  responses: {
    201: jsonResponse("Created Department", departmentItemSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const updateDepartmentRoute = createRoute({
  method: "patch",
  path: "/api/departments/{id}",
  tags: ["Departments"],
  summary: "Update department",
  description: "Update Department metadata (name, sort order, status)",
  request: {
    params: departmentIdParamSchema,
    body: requiredJsonBody(updateDepartmentBodySchema),
  },
  responses: {
    200: jsonResponse("Updated Department", departmentItemSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const moveDepartmentRoute = createRoute({
  method: "post",
  path: "/api/departments/{id}/move",
  tags: ["Departments"],
  summary: "Move department",
  description: "Atomically move a Department subtree to a new parent with cycle prevention",
  request: {
    params: departmentIdParamSchema,
    body: requiredJsonBody(moveDepartmentBodySchema),
  },
  responses: {
    200: jsonResponse("Moved Department", departmentItemSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const deleteDepartmentRoute = createRoute({
  method: "delete",
  path: "/api/departments/{id}",
  tags: ["Departments"],
  summary: "Delete department",
  description: "Delete a leaf Department without children or assigned Users",
  request: { params: departmentIdParamSchema },
  responses: {
    200: jsonResponse("Deleted Department", deleteDepartmentResponseSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

export const departmentsRouteContracts = [
  listDepartmentsRoute,
  createDepartmentRoute,
  updateDepartmentRoute,
  moveDepartmentRoute,
  deleteDepartmentRoute,
];

export function createDepartmentsRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createDepartmentService(runtime.db, runtime.authzService, {
    enableDemoModules: runtime.enableDemoModules,
  });

  router.openapi(
    {
      ...listDepartmentsRoute,
      middleware: runtime.protect({ permission: DEPARTMENT_TREE_READ_PERMISSIONS, mode: "ANY" }),
    },
    async (c) => {
      const query = c.req.valid("query");
      const items = await service.list(query, requireAuthzContext(c));
      return c.json({ items }, 200);
    },
  );

  router.openapi(
    {
      ...createDepartmentRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_DEPT_CREATE,
        audit: "system:dept:create",
      }),
    },
    async (c) => {
      const body = c.req.valid("json");
      const actor = requireAuthzContext(c);
      const created = await service.create(body, actor);
      await runtime.domainEventBus.publish("department.created", {
        id: created.id,
        name: created.name,
        parentId: created.parentId,
      });
      return c.json(created, 201);
    },
  );

  router.openapi(
    {
      ...updateDepartmentRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_DEPT_UPDATE,
        audit: "system:dept:update",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const body = c.req.valid("json");
      const actor = requireAuthzContext(c);
      const updated = await service.update({ id, ...body }, actor);
      await runtime.domainEventBus.publish("department.updated", {
        id: updated.id,
        name: updated.name,
        parentId: updated.parentId,
      });
      return c.json(updated, 200);
    },
  );

  router.openapi(
    {
      ...moveDepartmentRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_DEPT_UPDATE,
        audit: "system:dept:move",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const { targetParentId } = c.req.valid("json");
      const actor = requireAuthzContext(c);
      const moved = await service.move({ id, targetParentId }, actor);
      await runtime.domainEventBus.publish("department.updated", {
        id: moved.id,
        name: moved.name,
        parentId: moved.parentId,
      });
      return c.json(moved, 200);
    },
  );

  router.openapi(
    {
      ...deleteDepartmentRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_DEPT_DELETE,
        audit: "system:dept:delete",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const actor = requireAuthzContext(c);
      const result = await service.remove(id, actor);
      await runtime.domainEventBus.publish("department.deleted", { id: result.id });
      return c.json(result, 200);
    },
  );

  return router;
}
