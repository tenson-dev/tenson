import { createRoute } from "@hono/zod-openapi";
import type { AuthInstance } from "@workspace/auth/server";
import type { Database } from "@workspace/db";
import { PERMISSIONS } from "@workspace/shared";
import type { Pool } from "pg";

import { apiErrorResponseSchema, createOpenAPIApp } from "../../lib/openapi";
import { createAuthMiddleware } from "../../middlewares/auth";
import { requirePermission } from "../../middlewares/permission";
import type { AuthzService } from "../authz/service";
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

const listDepartmentsRoute = createRoute({
  method: "get",
  path: "/api/departments",
  tags: ["Departments"],
  summary: "List Departments ordered for organization tree construction",
  request: {
    query: departmentListQuerySchema,
  },
  responses: {
    200: {
      description: "Department list",
      content: { "application/json": { schema: departmentListResponseSchema } },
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

const createDepartmentRoute = createRoute({
  method: "post",
  path: "/api/departments",
  tags: ["Departments"],
  summary: "Create a child Department with computed ltree path",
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
    400: {
      description: "Validation error",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    403: {
      description: "Forbidden",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    404: {
      description: "Parent Department not found",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
  },
});

const updateDepartmentRoute = createRoute({
  method: "patch",
  path: "/api/departments/{id}",
  tags: ["Departments"],
  summary: "Update Department metadata (name, sort order, status)",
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
    400: {
      description: "Validation error",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    403: {
      description: "Forbidden",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    404: {
      description: "Department not found",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    409: {
      description: "Conflict",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
  },
});

const moveDepartmentRoute = createRoute({
  method: "post",
  path: "/api/departments/{id}/move",
  tags: ["Departments"],
  summary: "Atomically move a Department subtree to a new parent with cycle prevention",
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
    403: {
      description: "Forbidden",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    404: {
      description: "Department or target parent not found",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    409: {
      description: "Cycle or root move rejected",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
  },
});

const deleteDepartmentRoute = createRoute({
  method: "delete",
  path: "/api/departments/{id}",
  tags: ["Departments"],
  summary: "Delete a leaf Department without children or assigned Users",
  request: {
    params: departmentIdParamSchema,
  },
  responses: {
    200: {
      description: "Deleted Department",
      content: { "application/json": { schema: deleteDepartmentResponseSchema } },
    },
    403: {
      description: "Forbidden",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    404: {
      description: "Department not found",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
    409: {
      description: "Cannot delete root, parent, or non-empty Department",
      content: { "application/json": { schema: apiErrorResponseSchema } },
    },
  },
});

export function createDepartmentsRoute(
  auth: AuthInstance,
  pool: Pool,
  db: Database,
  authzService: AuthzService,
) {
  const router = createOpenAPIApp();
  const authMiddleware = createAuthMiddleware({ auth, pool, authzService });
  const service = createDepartmentService(db, authzService);

  router.use("/api/departments", authMiddleware);
  router.use("/api/departments/*", authMiddleware);

  // Reading the org tree is required by Department management as well as Role/User department pickers.
  router.use("/api/departments", async (c, next) => {
    if (c.req.method === "GET") {
      return requirePermission(
        [
          PERMISSIONS.SYSTEM_DEPT_LIST,
          PERMISSIONS.SYSTEM_ROLE_LIST,
          PERMISSIONS.SYSTEM_ROLE_CREATE,
          PERMISSIONS.SYSTEM_ROLE_UPDATE,
          PERMISSIONS.SYSTEM_USER_LIST,
          PERMISSIONS.SYSTEM_USER_CREATE,
          PERMISSIONS.SYSTEM_USER_UPDATE,
        ],
        "ANY",
      )(c, next);
    }
    if (c.req.method === "POST") {
      return requirePermission(PERMISSIONS.SYSTEM_DEPT_CREATE)(c, next);
    }
    await next();
    return undefined;
  });

  router.use("/api/departments/:id", async (c, next) => {
    if (c.req.method === "PATCH") {
      return requirePermission(PERMISSIONS.SYSTEM_DEPT_UPDATE)(c, next);
    }
    if (c.req.method === "DELETE") {
      return requirePermission(PERMISSIONS.SYSTEM_DEPT_DELETE)(c, next);
    }
    await next();
    return undefined;
  });

  router.use("/api/departments/:id/move", requirePermission(PERMISSIONS.SYSTEM_DEPT_UPDATE));

  router.openapi(listDepartmentsRoute, async (c) => {
    const query = c.req.valid("query");
    const items = await service.list(query);
    return c.json({ items }, 200);
  });

  router.openapi(createDepartmentRoute, async (c) => {
    const body = c.req.valid("json");
    const created = await service.create(body);
    return c.json(created, 201);
  });

  router.openapi(updateDepartmentRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const updated = await service.update({ id, ...body });
    return c.json(updated, 200);
  });

  router.openapi(moveDepartmentRoute, async (c) => {
    const { id } = c.req.valid("param");
    const { targetParentId } = c.req.valid("json");
    const moved = await service.move({ id, targetParentId });
    return c.json(moved, 200);
  });

  router.openapi(deleteDepartmentRoute, async (c) => {
    const { id } = c.req.valid("param");
    const result = await service.remove(id);
    return c.json(result, 200);
  });

  return router;
}
