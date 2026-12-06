import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@workspace/shared";

import { createOpenAPIApp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { setAuditDiff } from "../../middlewares/audit";
import { requireAuthContext } from "../../middlewares/auth";
import {
  createNoticeBodySchema,
  deleteNoticeResponseSchema,
  listInboxNoticesQuerySchema,
  listInboxNoticesResponseSchema,
  listNoticesQuerySchema,
  listNoticesResponseSchema,
  markNoticeReadResponseSchema,
  noticeIdParamSchema,
  noticeInboxDetailSchema,
  noticeItemSchema,
  updateNoticeBodySchema,
} from "./schema";
import { createNoticeService } from "./service";

export function createNoticesRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createNoticeService(runtime.db, runtime.eventHub);

  // Authenticated User inbox routes (registered before /{id})
  const listInboxNoticesRoute = createRoute({
    method: "get",
    path: "/api/notices/inbox",
    tags: ["Notices"],
    summary: "List published Notices and unread count for the authenticated User",
    middleware: runtime.protect(),
    request: { query: listInboxNoticesQuerySchema },
    responses: {
      200: {
        description: "Published Notices inbox",
        content: { "application/json": { schema: listInboxNoticesResponseSchema } },
      },
      ...errorResponses(401, 403),
    },
  });

  const getInboxNoticeRoute = createRoute({
    method: "get",
    path: "/api/notices/inbox/{id}",
    tags: ["Notices"],
    summary: "Read a published Notice detail (drafts return 404)",
    middleware: runtime.protect(),
    request: { params: noticeIdParamSchema },
    responses: {
      200: {
        description: "Published Notice detail",
        content: { "application/json": { schema: noticeInboxDetailSchema } },
      },
      ...errorResponses(401, 403, 404),
    },
  });

  const markInboxNoticeReadRoute = createRoute({
    method: "post",
    path: "/api/notices/inbox/{id}/read",
    tags: ["Notices"],
    summary: "Idempotently mark a published Notice as read for the authenticated User",
    middleware: runtime.protect({ audit: "system:notice:read" }),
    request: { params: noticeIdParamSchema },
    responses: {
      200: {
        description: "Notice read receipt and updated unread count",
        content: { "application/json": { schema: markNoticeReadResponseSchema } },
      },
      ...errorResponses(401, 403, 404),
    },
  });

  // Management routes
  const listNoticesRoute = createRoute({
    method: "get",
    path: "/api/notices",
    tags: ["Notices"],
    summary: "List all Notices (draft and published) for administration",
    middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_NOTICE_LIST }),
    request: { query: listNoticesQuerySchema },
    responses: {
      200: {
        description: "Paginated Notices",
        content: { "application/json": { schema: listNoticesResponseSchema } },
      },
      ...errorResponses(401, 403),
    },
  });

  const getNoticeRoute = createRoute({
    method: "get",
    path: "/api/notices/{id}",
    tags: ["Notices"],
    summary: "Get a Notice detail by id for administration",
    middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_NOTICE_LIST }),
    request: { params: noticeIdParamSchema },
    responses: {
      200: {
        description: "Notice detail",
        content: { "application/json": { schema: noticeItemSchema } },
      },
      ...errorResponses(401, 403, 404),
    },
  });

  const createNoticeRoute = createRoute({
    method: "post",
    path: "/api/notices",
    tags: ["Notices"],
    summary: "Create a draft Notice with strict Tiptap JSON AST validation",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_NOTICE_CREATE,
      audit: "system:notice:create",
    }),
    request: {
      body: {
        required: true,
        content: { "application/json": { schema: createNoticeBodySchema } },
      },
    },
    responses: {
      201: {
        description: "Created draft Notice",
        content: { "application/json": { schema: noticeItemSchema } },
      },
      ...errorResponses(400, 401, 403),
    },
  });

  const updateNoticeRoute = createRoute({
    method: "patch",
    path: "/api/notices/{id}",
    tags: ["Notices"],
    summary: "Update a Notice with strict Tiptap JSON AST validation",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_NOTICE_UPDATE,
      audit: "system:notice:update",
    }),
    request: {
      params: noticeIdParamSchema,
      body: {
        required: true,
        content: { "application/json": { schema: updateNoticeBodySchema } },
      },
    },
    responses: {
      200: {
        description: "Updated Notice",
        content: { "application/json": { schema: noticeItemSchema } },
      },
      ...errorResponses(400, 401, 403, 404),
    },
  });

  const publishNoticeRoute = createRoute({
    method: "post",
    path: "/api/notices/{id}/publish",
    tags: ["Notices"],
    summary: "Publish a draft Notice so all authenticated Users can read it",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_NOTICE_PUBLISH,
      audit: "system:notice:publish",
    }),
    request: { params: noticeIdParamSchema },
    responses: {
      200: {
        description: "Published Notice",
        content: { "application/json": { schema: noticeItemSchema } },
      },
      ...errorResponses(400, 401, 403, 404),
    },
  });

  const revokeNoticeRoute = createRoute({
    method: "post",
    path: "/api/notices/{id}/revoke",
    tags: ["Notices"],
    summary: "Revoke a published Notice back to draft status",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_NOTICE_PUBLISH,
      audit: "system:notice:revoke",
    }),
    request: { params: noticeIdParamSchema },
    responses: {
      200: {
        description: "Revoked draft Notice",
        content: { "application/json": { schema: noticeItemSchema } },
      },
      ...errorResponses(401, 403, 404),
    },
  });

  const deleteNoticeRoute = createRoute({
    method: "delete",
    path: "/api/notices/{id}",
    tags: ["Notices"],
    summary: "Delete a Notice and cascade its read receipts",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_NOTICE_DELETE,
      audit: "system:notice:delete",
    }),
    request: { params: noticeIdParamSchema },
    responses: {
      200: {
        description: "Deleted Notice",
        content: { "application/json": { schema: deleteNoticeResponseSchema } },
      },
      ...errorResponses(401, 403, 404),
    },
  });

  router.openapi(listInboxNoticesRoute, async (c) => {
    const query = c.req.valid("query");
    const userId = requireAuthContext(c).userId;
    return c.json(
      await service.listInbox(userId, {
        page: query.page,
        pageSize: query.pageSize,
        keyword: query.keyword,
        noticeType: query.noticeType,
        unreadOnly: query.unreadOnly === "true",
      }),
      200,
    );
  });

  router.openapi(getInboxNoticeRoute, async (c) => {
    const { id } = c.req.valid("param");
    const userId = requireAuthContext(c).userId;
    return c.json(await service.getInboxById(userId, id), 200);
  });

  router.openapi(markInboxNoticeReadRoute, async (c) => {
    const { id } = c.req.valid("param");
    const userId = requireAuthContext(c).userId;
    return c.json(await service.markInboxRead(userId, id), 200);
  });

  router.openapi(listNoticesRoute, async (c) => {
    const query = c.req.valid("query");
    return c.json(await service.listAdmin(query), 200);
  });

  router.openapi(getNoticeRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await service.getAdminById(id), 200);
  });

  router.openapi(createNoticeRoute, async (c) => {
    const body = c.req.valid("json");
    const actorUserId = requireAuthContext(c).userId;
    return c.json(await service.create(body, actorUserId, (diff) => setAuditDiff(c, diff)), 201);
  });

  router.openapi(updateNoticeRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    return c.json(await service.update(id, body, (diff) => setAuditDiff(c, diff)), 200);
  });

  router.openapi(publishNoticeRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await service.publish(id, (diff) => setAuditDiff(c, diff)), 200);
  });

  router.openapi(revokeNoticeRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await service.revoke(id, (diff) => setAuditDiff(c, diff)), 200);
  });

  router.openapi(deleteNoticeRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await service.remove(id, (diff) => setAuditDiff(c, diff)), 200);
  });

  return router;
}
