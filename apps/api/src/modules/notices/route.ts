import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";

import {
  errorResponses,
  createOpenAPIApp,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthContext, requireAuthzContext } from "../../middlewares/auth";
import {
  createNoticeBodySchema,
  deleteNoticeResponseSchema,
  listInboxNoticesQuerySchema,
  listInboxNoticesResponseSchema,
  listNoticeReadersQuerySchema,
  listNoticeReadersResponseSchema,
  listNoticesQuerySchema,
  listNoticesResponseSchema,
  markNoticeReadBodySchema,
  markNoticeReadResponseSchema,
  noticeIdParamSchema,
  noticeInboxDetailSchema,
  noticeItemSchema,
  noticeWriteQuerySchema,
  updateNoticeBodySchema,
} from "./schema";
import { createNoticeService } from "./service";

const listInboxNoticesRoute = createRoute({
  method: "get",
  path: "/api/notices/inbox",
  tags: ["Notices"],
  summary: "List inbox notices",
  description: "List published Notices and unread count for the authenticated User",
  request: { query: listInboxNoticesQuerySchema },
  responses: {
    200: jsonResponse("Published Notices inbox", listInboxNoticesResponseSchema),
    ...errorResponses(401, 403),
  },
});

const getInboxNoticeRoute = createRoute({
  method: "get",
  path: "/api/notices/inbox/{id}",
  tags: ["Notices"],
  summary: "Get inbox notice",
  description: "Read a published Notice detail (draft and revoked Notices return 404)",
  request: { params: noticeIdParamSchema },
  responses: {
    200: jsonResponse("Published Notice detail", noticeInboxDetailSchema),
    ...errorResponses(401, 403, 404),
  },
});

const markInboxNoticeReadRoute = createRoute({
  method: "post",
  path: "/api/notices/inbox/{id}/read",
  tags: ["Notices"],
  summary: "Mark notice read",
  description: "Mark the displayed Notice publication as read for the authenticated User",
  request: { params: noticeIdParamSchema, body: requiredJsonBody(markNoticeReadBodySchema) },
  responses: {
    200: jsonResponse("Notice read receipt and updated unread count", markNoticeReadResponseSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const listNoticesRoute = createRoute({
  method: "get",
  path: "/api/notices",
  tags: ["Notices"],
  summary: "List notices",
  description: "List all Notices (draft, published and revoked) for administration",
  request: { query: listNoticesQuerySchema },
  responses: {
    200: jsonResponse("Paginated Notices", listNoticesResponseSchema),
    ...errorResponses(401, 403),
  },
});

const getNoticeRoute = createRoute({
  method: "get",
  path: "/api/notices/{id}",
  tags: ["Notices"],
  summary: "Get notice",
  description: "Get a Notice detail by id for administration",
  request: { params: noticeIdParamSchema },
  responses: {
    200: jsonResponse("Notice detail", noticeItemSchema),
    ...errorResponses(401, 403, 404),
  },
});

const listNoticeReadersRoute = createRoute({
  method: "get",
  path: "/api/notices/{id}/readers",
  tags: ["Notices"],
  summary: "List notice readers",
  description: "List visible Users and their first read times for the current Notice publication",
  request: { params: noticeIdParamSchema, query: listNoticeReadersQuerySchema },
  responses: {
    200: jsonResponse("Paginated readers within User Data Scope", listNoticeReadersResponseSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const createNoticeRoute = createRoute({
  method: "post",
  path: "/api/notices",
  tags: ["Notices"],
  summary: "Create notice",
  description: "Create a draft Notice with strict Tiptap JSON AST validation",
  request: {
    body: requiredJsonBody(createNoticeBodySchema),
  },
  responses: {
    201: jsonResponse("Created draft Notice", noticeItemSchema),
    ...errorResponses(400, 401, 403),
  },
});

const updateNoticeRoute = createRoute({
  method: "patch",
  path: "/api/notices/{id}",
  tags: ["Notices"],
  summary: "Update notice",
  description: "Update a draft or revoked Notice with strict Tiptap JSON AST validation",
  request: {
    params: noticeIdParamSchema,
    query: noticeWriteQuerySchema,
    body: requiredJsonBody(updateNoticeBodySchema),
  },
  responses: {
    200: jsonResponse("Updated Notice", noticeItemSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const publishNoticeRoute = createRoute({
  method: "post",
  path: "/api/notices/{id}/publish",
  tags: ["Notices"],
  summary: "Publish notice",
  description:
    "Publish a draft or republish a revoked Notice so all authenticated Users can read it",
  request: { params: noticeIdParamSchema, query: noticeWriteQuerySchema },
  responses: {
    200: jsonResponse("Published Notice", noticeItemSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const revokeNoticeRoute = createRoute({
  method: "post",
  path: "/api/notices/{id}/revoke",
  tags: ["Notices"],
  summary: "Revoke notice",
  description: "Revoke a published Notice and retain its publication time",
  request: { params: noticeIdParamSchema, query: noticeWriteQuerySchema },
  responses: {
    200: jsonResponse("Revoked Notice", noticeItemSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const deleteNoticeRoute = createRoute({
  method: "delete",
  path: "/api/notices/{id}",
  tags: ["Notices"],
  summary: "Delete notice",
  description: "Delete a draft or revoked Notice and cascade its read receipts",
  request: { params: noticeIdParamSchema, query: noticeWriteQuerySchema },
  responses: {
    200: jsonResponse("Deleted Notice", deleteNoticeResponseSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

export const noticesRouteContracts = [
  listInboxNoticesRoute,
  getInboxNoticeRoute,
  markInboxNoticeReadRoute,
  listNoticesRoute,
  getNoticeRoute,
  listNoticeReadersRoute,
  createNoticeRoute,
  updateNoticeRoute,
  publishNoticeRoute,
  revokeNoticeRoute,
  deleteNoticeRoute,
];

export function createNoticesRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createNoticeService(runtime.db, runtime.eventHub);

  // Authenticated User inbox routes (registered before /{id})
  // Management routes
  router.openapi({ ...listInboxNoticesRoute, middleware: runtime.protect() }, async (c) => {
    const query = c.req.valid("query");
    const userId = requireAuthContext(c).userId;
    return c.json(
      await service.listInbox(userId, {
        ...query,
        unreadOnly: query.unreadOnly === "true",
      }),
      200,
    );
  });

  router.openapi({ ...getInboxNoticeRoute, middleware: runtime.protect() }, async (c) => {
    const { id } = c.req.valid("param");
    const userId = requireAuthContext(c).userId;
    return c.json(await service.getInboxById(userId, id), 200);
  });

  router.openapi(
    {
      ...markInboxNoticeReadRoute,
      middleware: runtime.protect({ audit: "system:notice:read", blockImpersonation: true }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const userId = requireAuthContext(c).userId;
      const { publicationNumber } = c.req.valid("json");
      return c.json(await service.markInboxRead(userId, id, publicationNumber), 200);
    },
  );

  router.openapi(
    {
      ...listNoticesRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_NOTICE_LIST }),
    },
    async (c) => {
      const query = c.req.valid("query");
      return c.json(await service.listAdmin(query), 200);
    },
  );

  router.openapi(
    {
      ...getNoticeRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_NOTICE_LIST }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      return c.json(await service.getAdminById(id), 200);
    },
  );

  router.openapi(
    {
      ...listNoticeReadersRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_NOTICE_LIST }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      return c.json(
        await service.listReaders(id, c.req.valid("query"), requireAuthzContext(c)),
        200,
      );
    },
  );

  router.openapi(
    {
      ...createNoticeRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_NOTICE_CREATE,
        audit: { action: "system:notice:create", failClosedRequestFields: ["content"] },
      }),
    },
    async (c) => {
      const body = c.req.valid("json");
      const actorUserId = requireAuthzContext(c).userId;
      return c.json(await service.create(body, actorUserId), 201);
    },
  );

  router.openapi(
    {
      ...updateNoticeRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_NOTICE_UPDATE,
        audit: { action: "system:notice:update", failClosedRequestFields: ["content"] },
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const body = c.req.valid("json");
      const { expectedUpdatedAt } = c.req.valid("query");
      return c.json(await service.update(id, body, expectedUpdatedAt), 200);
    },
  );

  router.openapi(
    {
      ...publishNoticeRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_NOTICE_PUBLISH,
        audit: "system:notice:publish",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const { expectedUpdatedAt } = c.req.valid("query");
      const published = await service.publish(id, expectedUpdatedAt, requireAuthContext(c).userId);
      await runtime.domainEventBus.publish("notice.published", {
        id: published.id,
        title: published.title,
        publicationNumber: published.publicationNumber,
      });
      return c.json(published, 200);
    },
  );

  router.openapi(
    {
      ...revokeNoticeRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_NOTICE_PUBLISH,
        audit: "system:notice:revoke",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const { expectedUpdatedAt } = c.req.valid("query");
      return c.json(
        await service.revoke(id, expectedUpdatedAt, requireAuthzContext(c).userId),
        200,
      );
    },
  );

  router.openapi(
    {
      ...deleteNoticeRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_NOTICE_DELETE,
        audit: "system:notice:delete",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const { expectedUpdatedAt } = c.req.valid("query");
      return c.json(await service.remove(id, expectedUpdatedAt), 200);
    },
  );

  return router;
}
