import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@workspace/shared";

import { createOpenAPIApp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { setAuditDiff } from "../../middlewares/audit";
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
  PERMISSIONS.SYSTEM_ROLE_LIST,
  PERMISSIONS.SYSTEM_ROLE_CREATE,
  PERMISSIONS.SYSTEM_ROLE_UPDATE,
  PERMISSIONS.SYSTEM_USER_LIST,
  PERMISSIONS.SYSTEM_USER_CREATE,
  PERMISSIONS.SYSTEM_USER_UPDATE,
  PERMISSIONS.MONITOR_ONLINE_LIST,
] as const;

export function createDepartmentsRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createDepartmentService(runtime.db, runtime.authzService);

  const listDepartmentsRoute = createRoute({
    method: "get",
    path: "/api/departments",
    tags: ["Departments"],
    summary: "List Departments ordered for organization tree construction",
    middleware: runtime.protect({ permission: DEPARTMENT_TREE_READ_PERMISSIONS, mode: "ANY" }),
    request: { query: departmentListQuerySchema },
    responses: {
      200: {
        description: "Department list",
        content: { "application/json": { schema: departmentListResponseSchema } },
      },
      ...errorResponses(401, 403),
    },
  });

  const createDepartmentRoute = createRoute({
    method: "post",
    path: "/api/departments",
    tags: ["Departments"],
    summary: "Create a child Department with computed ltree path",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_DEPT_CREATE,
      audit: "system:dept:create",
    }),
    request: {
      body: {
        required: true,
        content: { "application/json": { schema: createDepartmentBodySchema } },
      },
    },
    responses: {
      201: {
        description: "Created Department",
        content: { "application/json": { schema: departmentItemSchema } },
      },
      ...errorResponses(400, 401, 403, 404),
    },
  });

  const updateDepartmentRoute = createRoute({
    method: "patch",
    path: "/api/departments/{id}",
    tags: ["Departments"],
    summary: "Update Department metadata (name, sort order, status)",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_DEPT_UPDATE,
      audit: "system:dept:update",
    }),
    request: {
      params: departmentIdParamSchema,
      body: {
        required: true,
        content: { "application/json": { schema: updateDepartmentBodySchema } },
      },
    },
    responses: {
      200: {
        description: "Updated Department",
        content: { "application/json": { schema: departmentItemSchema } },
      },
      ...errorResponses(400, 401, 403, 404, 409),
    },
  });

  const moveDepartmentRoute = createRoute({
    method: "post",
    path: "/api/departments/{id}/move",
    tags: ["Departments"],
    summary: "Atomically move a Department subtree to a new parent with cycle prevention",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_DEPT_UPDATE,
      audit: "system:dept:move",
    }),
    request: {
      params: departmentIdParamSchema,
      body: {
        required: true,
        content: { "application/json": { schema: moveDepartmentBodySchema } },
      },
    },
    responses: {
      200: {
        description: "Moved Department",
        content: { "application/json": { schema: departmentItemSchema } },
      },
      ...errorResponses(400, 401, 403, 404, 409),
    },
  });

  const deleteDepartmentRoute = createRoute({
    method: "delete",
    path: "/api/departments/{id}",
    tags: ["Departments"],
    summary: "Delete a leaf Department without children or assigned Users",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_DEPT_DELETE,
      audit: "system:dept:delete",
    }),
    request: { params: departmentIdParamSchema },
    responses: {
      200: {
        description: "Deleted Department",
        content: { "application/json": { schema: deleteDepartmentResponseSchema } },
      },
      ...errorResponses(400, 401, 403, 404, 409),
    },
  });

  router.openapi(listDepartmentsRoute, async (c) => {
    const query = c.req.valid("query");
    const items = await service.list(query);
    return c.json({ items }, 200);
  });

  router.openapi(createDepartmentRoute, async (c) => {
    const body = c.req.valid("json");
    const actor = requireAuthzContext(c);
    const created = await service.create(body, actor);
    setAuditDiff(c, { before: null, after: created });
    return c.json(created, 201);
  });

  router.openapi(updateDepartmentRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const actor = requireAuthzContext(c);
    const updated = await service.update({ id, ...body }, actor, (diff) => setAuditDiff(c, diff));
    return c.json(updated, 200);
  });

  router.openapi(moveDepartmentRoute, async (c) => {
    const { id } = c.req.valid("param");
    const { targetParentId } = c.req.valid("json");
    const actor = requireAuthzContext(c);
    const moved = await service.move({ id, targetParentId }, actor, (diff) =>
      setAuditDiff(c, diff),
    );
    return c.json(moved, 200);
  });

  router.openapi(deleteDepartmentRoute, async (c) => {
    const { id } = c.req.valid("param");
    const actor = requireAuthzContext(c);
    const result = await service.remove(id, actor, (diff) => setAuditDiff(c, diff));
    return c.json(result, 200);
  });

  return router;
}
