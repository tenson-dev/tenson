import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@workspace/shared";

import { createOpenAPIApp, jsonResponse, requiredJsonBody } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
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
      200: jsonResponse("Published Notices inbox", listInboxNoticesResponseSchema),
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
      200: jsonResponse("Published Notice detail", noticeInboxDetailSchema),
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
      200: jsonResponse(
        "Notice read receipt and updated unread count",
        markNoticeReadResponseSchema,
      ),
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
      200: jsonResponse("Paginated Notices", listNoticesResponseSchema),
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
      200: jsonResponse("Notice detail", noticeItemSchema),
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
    summary: "Update a Notice with strict Tiptap JSON AST validation",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_NOTICE_UPDATE,
      audit: "system:notice:update",
    }),
    request: {
      params: noticeIdParamSchema,
      body: requiredJsonBody(updateNoticeBodySchema),
    },
    responses: {
      200: jsonResponse("Updated Notice", noticeItemSchema),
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
      200: jsonResponse("Published Notice", noticeItemSchema),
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
      200: jsonResponse("Revoked draft Notice", noticeItemSchema),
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
      200: jsonResponse("Deleted Notice", deleteNoticeResponseSchema),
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
    return c.json(await service.create(body, actorUserId), 201);
  });

  router.openapi(updateNoticeRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    return c.json(await service.update(id, body), 200);
  });

  router.openapi(publishNoticeRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await service.publish(id), 200);
  });

  router.openapi(revokeNoticeRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await service.revoke(id), 200);
  });

  router.openapi(deleteNoticeRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await service.remove(id), 200);
  });

  return router;
}
