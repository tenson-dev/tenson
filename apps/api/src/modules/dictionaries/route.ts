import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import { getRequestPreferences } from "../../lib/http/i18n";
import {
  errorResponses,
  createOpenAPIApp,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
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

const getDictByCodeRoute = createRoute({
  method: "get",
  path: "/api/dictionaries/by-code/{code}",
  tags: ["Dictionaries"],
  summary: "Get dictionary by code",
  description: "Read enabled Dictionary Items by code (Redis-cached, open to authenticated Users)",
  request: { params: dictCodeParamSchema },
  responses: {
    200: jsonResponse("Active Dictionary Items for the given code", dictPublicLookupResponseSchema),
    ...errorResponses(401, 403),
  },
});

const refreshDictCacheRoute = createRoute({
  method: "post",
  path: "/api/dictionaries/refresh-cache",
  tags: ["Dictionaries"],
  summary: "Refresh dictionary cache",
  description: "Clear all cached Dictionary entries from Redis",
  responses: {
    200: jsonResponse("Cleared Redis Dictionary cache keys", refreshCacheResponseSchema),
    ...errorResponses(401, 403),
  },
});

const listDictTypesRoute = createRoute({
  method: "get",
  path: "/api/dictionaries",
  tags: ["Dictionaries"],
  summary: "List dictionaries",
  description: "List Dictionaries with pagination and filtering",
  request: { query: listDictTypesQuerySchema },
  responses: {
    200: jsonResponse("Paginated Dictionaries", listDictTypesResponseSchema),
    ...errorResponses(401, 403),
  },
});

const createDictTypeRoute = createRoute({
  method: "post",
  path: "/api/dictionaries",
  tags: ["Dictionaries"],
  summary: "Create dictionary",
  request: {
    body: requiredJsonBody(createDictTypeBodySchema),
  },
  responses: {
    201: jsonResponse("Created Dictionary", dictTypeItemSchema),
    ...errorResponses(400, 401, 403, 409),
  },
});

const updateDictTypeRoute = createRoute({
  method: "patch",
  path: "/api/dictionaries/{id}",
  tags: ["Dictionaries"],
  summary: "Update dictionary",
  description: "Update a Dictionary and invalidate its Redis cache",
  request: {
    params: dictTypeIdParamSchema,
    body: requiredJsonBody(updateDictTypeBodySchema),
  },
  responses: {
    200: jsonResponse("Updated Dictionary", dictTypeItemSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const deleteDictTypeRoute = createRoute({
  method: "delete",
  path: "/api/dictionaries/{id}",
  tags: ["Dictionaries"],
  summary: "Delete dictionary",
  description: "Delete an empty custom Dictionary",
  request: { params: dictTypeIdParamSchema },
  responses: {
    200: jsonResponse("Deleted Dictionary", deleteDictEntityResponseSchema),
    ...errorResponses(401, 403, 404, 409),
  },
});

const listDictItemsRoute = createRoute({
  method: "get",
  path: "/api/dictionaries/{typeId}/items",
  tags: ["Dictionaries"],
  summary: "List dictionary items",
  request: { params: dictItemsTypeIdParamSchema },
  responses: {
    200: jsonResponse("Dictionary Items", listDictItemsResponseSchema),
    ...errorResponses(401, 403, 404),
  },
});

const createDictItemRoute = createRoute({
  method: "post",
  path: "/api/dictionaries/{typeId}/items",
  tags: ["Dictionaries"],
  summary: "Create dictionary item",
  description: "Create a Dictionary Item and invalidate parent Dictionary cache",
  request: {
    params: dictItemsTypeIdParamSchema,
    body: requiredJsonBody(createDictItemBodySchema),
  },
  responses: {
    201: jsonResponse("Created Dictionary Item", dictDataItemSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const updateDictItemRoute = createRoute({
  method: "patch",
  path: "/api/dictionaries/{typeId}/items/{itemId}",
  tags: ["Dictionaries"],
  summary: "Update dictionary item",
  description: "Update a Dictionary Item and invalidate parent Dictionary cache",
  request: {
    params: dictItemIdParamSchema,
    body: requiredJsonBody(updateDictItemBodySchema),
  },
  responses: {
    200: jsonResponse("Updated Dictionary Item", dictDataItemSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const deleteDictItemRoute = createRoute({
  method: "delete",
  path: "/api/dictionaries/{typeId}/items/{itemId}",
  tags: ["Dictionaries"],
  summary: "Delete dictionary item",
  description: "Delete a Dictionary Item from a custom Dictionary and invalidate its cache",
  request: { params: dictItemIdParamSchema },
  responses: {
    200: jsonResponse("Deleted Dictionary Item", deleteDictEntityResponseSchema),
    ...errorResponses(401, 403, 404, 409),
  },
});

export const dictionariesRouteContracts = [
  getDictByCodeRoute,
  refreshDictCacheRoute,
  listDictTypesRoute,
  createDictTypeRoute,
  updateDictTypeRoute,
  deleteDictTypeRoute,
  listDictItemsRoute,
  createDictItemRoute,
  updateDictItemRoute,
  deleteDictItemRoute,
];

export function createDictionariesRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createDictionaryService(runtime.db, runtime.redis);

  router.openapi({ ...getDictByCodeRoute, middleware: runtime.protect() }, async (c) => {
    const { code } = c.req.valid("param");
    return c.json(await service.getActiveItemsByCode(code, getRequestPreferences(c).locale), 200);
  });

  router.openapi(
    {
      ...refreshDictCacheRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_DICT_REFRESH,
        audit: "system:dict:refresh-cache",
      }),
    },
    async (c) => {
      return c.json(await service.refreshCache(), 200);
    },
  );

  router.openapi(
    {
      ...listDictTypesRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_DICT_LIST }),
    },
    async (c) => {
      const query = c.req.valid("query");
      return c.json(await service.listTypes(query, getRequestPreferences(c).locale), 200);
    },
  );

  router.openapi(
    {
      ...createDictTypeRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_DICT_CREATE,
        audit: "system:dict:create",
      }),
    },
    async (c) => {
      const body = c.req.valid("json");
      return c.json(await service.createType(body), 201);
    },
  );

  router.openapi(
    {
      ...updateDictTypeRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_DICT_UPDATE,
        audit: "system:dict:update",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const body = c.req.valid("json");
      return c.json(await service.updateType(id, body), 200);
    },
  );

  router.openapi(
    {
      ...deleteDictTypeRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_DICT_DELETE,
        audit: "system:dict:delete",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      return c.json(await service.removeType(id), 200);
    },
  );

  router.openapi(
    {
      ...listDictItemsRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_DICT_LIST }),
    },
    async (c) => {
      const { typeId } = c.req.valid("param");
      return c.json({ items: await service.listItems(typeId) }, 200);
    },
  );

  router.openapi(
    {
      ...createDictItemRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_DICT_CREATE,
        audit: "system:dict:item:create",
      }),
    },
    async (c) => {
      const { typeId } = c.req.valid("param");
      const body = c.req.valid("json");
      return c.json(await service.createItem(typeId, body), 201);
    },
  );

  router.openapi(
    {
      ...updateDictItemRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_DICT_UPDATE,
        audit: "system:dict:item:update",
      }),
    },
    async (c) => {
      const { typeId, itemId } = c.req.valid("param");
      const body = c.req.valid("json");
      return c.json(await service.updateItem(typeId, itemId, body), 200);
    },
  );

  router.openapi(
    {
      ...deleteDictItemRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_DICT_DELETE,
        audit: "system:dict:item:delete",
      }),
    },
    async (c) => {
      const { typeId, itemId } = c.req.valid("param");
      return c.json(await service.removeItem(typeId, itemId), 200);
    },
  );

  return router;
}
