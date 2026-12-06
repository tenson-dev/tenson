import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@workspace/shared";

import { createOpenAPIApp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { setAuditDiff } from "../../middlewares/audit";
import {
  createDictItemBodySchema,
  createDictTypeBodySchema,
  deleteDictEntityResponseSchema,
  dictCodeParamSchema,
  dictDataItemSchema,
  dictItemIdParamSchema,
  dictItemsTypeIdParamSchema,
  dictPublicLookupResponseSchema,
  dictTypeIdParamSchema,
  dictTypeItemSchema,
  listDictItemsResponseSchema,
  listDictTypesQuerySchema,
  listDictTypesResponseSchema,
  refreshCacheResponseSchema,
  updateDictItemBodySchema,
  updateDictTypeBodySchema,
} from "./schema";
import { createDictionaryService } from "./service";

export function createDictionariesRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createDictionaryService(runtime.db, runtime.redis);

  const getDictByCodeRoute = createRoute({
    method: "get",
    path: "/api/dictionaries/by-code/{code}",
    tags: ["Dictionaries"],
    summary: "Read enabled Dictionary Items by code (Redis-cached, open to authenticated Users)",
    middleware: runtime.protect(),
    request: { params: dictCodeParamSchema },
    responses: {
      200: {
        description: "Active Dictionary Items for the given code",
        content: { "application/json": { schema: dictPublicLookupResponseSchema } },
      },
      ...errorResponses(401, 403),
    },
  });

  const refreshDictCacheRoute = createRoute({
    method: "post",
    path: "/api/dictionaries/refresh-cache",
    tags: ["Dictionaries"],
    summary: "Clear all cached Dictionary entries from Redis",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_DICT_REFRESH,
      audit: "system:dict:refresh-cache",
    }),
    responses: {
      200: {
        description: "Cleared Redis Dictionary cache keys",
        content: { "application/json": { schema: refreshCacheResponseSchema } },
      },
      ...errorResponses(401, 403),
    },
  });

  const listDictTypesRoute = createRoute({
    method: "get",
    path: "/api/dictionaries",
    tags: ["Dictionaries"],
    summary: "List Dictionaries with pagination and filtering",
    middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_DICT_LIST }),
    request: { query: listDictTypesQuerySchema },
    responses: {
      200: {
        description: "Paginated Dictionaries",
        content: { "application/json": { schema: listDictTypesResponseSchema } },
      },
      ...errorResponses(401, 403),
    },
  });

  const createDictTypeRoute = createRoute({
    method: "post",
    path: "/api/dictionaries",
    tags: ["Dictionaries"],
    summary: "Create a Dictionary",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_DICT_CREATE,
      audit: "system:dict:create",
    }),
    request: {
      body: {
        required: true,
        content: { "application/json": { schema: createDictTypeBodySchema } },
      },
    },
    responses: {
      201: {
        description: "Created Dictionary",
        content: { "application/json": { schema: dictTypeItemSchema } },
      },
      ...errorResponses(400, 401, 403, 409),
    },
  });

  const updateDictTypeRoute = createRoute({
    method: "patch",
    path: "/api/dictionaries/{id}",
    tags: ["Dictionaries"],
    summary: "Update a Dictionary and invalidate its Redis cache",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_DICT_UPDATE,
      audit: "system:dict:update",
    }),
    request: {
      params: dictTypeIdParamSchema,
      body: {
        required: true,
        content: { "application/json": { schema: updateDictTypeBodySchema } },
      },
    },
    responses: {
      200: {
        description: "Updated Dictionary",
        content: { "application/json": { schema: dictTypeItemSchema } },
      },
      ...errorResponses(400, 401, 403, 404),
    },
  });

  const deleteDictTypeRoute = createRoute({
    method: "delete",
    path: "/api/dictionaries/{id}",
    tags: ["Dictionaries"],
    summary: "Delete an empty Dictionary",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_DICT_DELETE,
      audit: "system:dict:delete",
    }),
    request: { params: dictTypeIdParamSchema },
    responses: {
      200: {
        description: "Deleted Dictionary",
        content: { "application/json": { schema: deleteDictEntityResponseSchema } },
      },
      ...errorResponses(401, 403, 404, 409),
    },
  });

  const listDictItemsRoute = createRoute({
    method: "get",
    path: "/api/dictionaries/{typeId}/items",
    tags: ["Dictionaries"],
    summary: "List all Dictionary Items for a Dictionary",
    middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_DICT_LIST }),
    request: { params: dictItemsTypeIdParamSchema },
    responses: {
      200: {
        description: "Dictionary Items",
        content: { "application/json": { schema: listDictItemsResponseSchema } },
      },
      ...errorResponses(401, 403, 404),
    },
  });

  const createDictItemRoute = createRoute({
    method: "post",
    path: "/api/dictionaries/{typeId}/items",
    tags: ["Dictionaries"],
    summary: "Create a Dictionary Item and invalidate parent Dictionary cache",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_DICT_CREATE,
      audit: "system:dict:item:create",
    }),
    request: {
      params: dictItemsTypeIdParamSchema,
      body: {
        required: true,
        content: { "application/json": { schema: createDictItemBodySchema } },
      },
    },
    responses: {
      201: {
        description: "Created Dictionary Item",
        content: { "application/json": { schema: dictDataItemSchema } },
      },
      ...errorResponses(400, 401, 403, 404, 409),
    },
  });

  const updateDictItemRoute = createRoute({
    method: "patch",
    path: "/api/dictionaries/{typeId}/items/{itemId}",
    tags: ["Dictionaries"],
    summary: "Update a Dictionary Item and invalidate parent Dictionary cache",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_DICT_UPDATE,
      audit: "system:dict:item:update",
    }),
    request: {
      params: dictItemIdParamSchema,
      body: {
        required: true,
        content: { "application/json": { schema: updateDictItemBodySchema } },
      },
    },
    responses: {
      200: {
        description: "Updated Dictionary Item",
        content: { "application/json": { schema: dictDataItemSchema } },
      },
      ...errorResponses(400, 401, 403, 404, 409),
    },
  });

  const deleteDictItemRoute = createRoute({
    method: "delete",
    path: "/api/dictionaries/{typeId}/items/{itemId}",
    tags: ["Dictionaries"],
    summary: "Delete a Dictionary Item and invalidate parent Dictionary cache",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_DICT_DELETE,
      audit: "system:dict:item:delete",
    }),
    request: { params: dictItemIdParamSchema },
    responses: {
      200: {
        description: "Deleted Dictionary Item",
        content: { "application/json": { schema: deleteDictEntityResponseSchema } },
      },
      ...errorResponses(401, 403, 404),
    },
  });

  router.openapi(getDictByCodeRoute, async (c) => {
    const { code } = c.req.valid("param");
    return c.json(await service.getActiveItemsByCode(code), 200);
  });

  router.openapi(refreshDictCacheRoute, async (c) => {
    return c.json(await service.refreshCache((diff) => setAuditDiff(c, diff)), 200);
  });

  router.openapi(listDictTypesRoute, async (c) => {
    const query = c.req.valid("query");
    return c.json(await service.listTypes(query), 200);
  });

  router.openapi(createDictTypeRoute, async (c) => {
    const body = c.req.valid("json");
    return c.json(await service.createType(body, (diff) => setAuditDiff(c, diff)), 201);
  });

  router.openapi(updateDictTypeRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    return c.json(await service.updateType(id, body, (diff) => setAuditDiff(c, diff)), 200);
  });

  router.openapi(deleteDictTypeRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await service.removeType(id, (diff) => setAuditDiff(c, diff)), 200);
  });

  router.openapi(listDictItemsRoute, async (c) => {
    const { typeId } = c.req.valid("param");
    return c.json({ items: await service.listItems(typeId) }, 200);
  });

  router.openapi(createDictItemRoute, async (c) => {
    const { typeId } = c.req.valid("param");
    const body = c.req.valid("json");
    return c.json(await service.createItem(typeId, body, (diff) => setAuditDiff(c, diff)), 201);
  });

  router.openapi(updateDictItemRoute, async (c) => {
    const { typeId, itemId } = c.req.valid("param");
    const body = c.req.valid("json");
    return c.json(
      await service.updateItem(typeId, itemId, body, (diff) => setAuditDiff(c, diff)),
      200,
    );
  });

  router.openapi(deleteDictItemRoute, async (c) => {
    const { typeId, itemId } = c.req.valid("param");
    return c.json(await service.removeItem(typeId, itemId, (diff) => setAuditDiff(c, diff)), 200);
  });

  return router;
}
