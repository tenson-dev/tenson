import { createRoute } from "@hono/zod-openapi";
import { FILE_SELECTION_PERMISSIONS, PERMISSIONS } from "@tenson/shared";

import {
  createOpenAPIApp,
  errorResponses,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthzContext } from "../../middlewares/auth";
import { fileCandidatesSchema } from "../attachments/schema";
import { fileDownloadUrlResponseSchema, filePreviewUrlResponseSchema } from "../storage/schema";
import { attachmentExample } from "./definition";
import {
  attachmentDownloadParamSchema,
  attachmentExampleDetailSchema,
  attachmentExampleSchema,
  candidateParamSchema,
  createAttachmentExampleSchema,
  exampleCandidateQuerySchema,
  recordNoParamSchema,
  updateAttachmentExampleSchema,
} from "./schema";
import { createAttachmentExampleService } from "./service";

const listCandidatesRoute = createRoute({
  method: "get",
  path: "/api/attachment-examples/{field}/candidates",
  tags: ["Attachment examples"],
  summary: "List candidate files",
  description: "List eligible standalone files for creation or for editing the supplied recordNo",
  request: { params: candidateParamSchema, query: exampleCandidateQuerySchema },
  responses: {
    200: jsonResponse("Files available for this field", fileCandidatesSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const createExampleRoute = createRoute({
  method: "post",
  path: "/api/attachment-examples",
  tags: ["Attachment examples"],
  summary: "Create attachment example",
  description: "Create an example record and save its attachments",
  request: { body: requiredJsonBody(createAttachmentExampleSchema) },
  responses: {
    201: jsonResponse("Example record", attachmentExampleSchema),
    ...errorResponses(400, 401, 403, 409),
  },
});

const getExampleRoute = createRoute({
  method: "get",
  path: "/api/attachment-examples/{recordNo}",
  tags: ["Attachment examples"],
  summary: "Get attachment example",
  description: "Read an example record and its ordered attachments by record number",
  request: { params: recordNoParamSchema },
  responses: {
    200: jsonResponse("Example record with attachments", attachmentExampleDetailSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const updateExampleRoute = createRoute({
  method: "patch",
  path: "/api/attachment-examples/{recordNo}",
  tags: ["Attachment examples"],
  summary: "Update attachment example",
  description:
    "Replace submitted fields only if their ordered IDs still match expected. An empty array clears a field.",
  request: { params: recordNoParamSchema, body: requiredJsonBody(updateAttachmentExampleSchema) },
  responses: {
    200: jsonResponse("Updated example record", attachmentExampleSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const deleteExampleRoute = createRoute({
  method: "delete",
  path: "/api/attachment-examples/{recordNo}",
  tags: ["Attachment examples"],
  summary: "Delete attachment example",
  description: "Delete an example record and detach all its files",
  request: { params: recordNoParamSchema },
  responses: {
    200: jsonResponse("Deleted example record", attachmentExampleSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const downloadRoute = createRoute({
  method: "get",
  path: "/api/attachment-examples/{recordNo}/{field}/{fileId}/download-url",
  tags: ["Attachment examples"],
  summary: "Get attachment download URL",
  description: "Download an attachment of a readable example record",
  request: { params: attachmentDownloadParamSchema },
  responses: {
    200: jsonResponse("Controlled short-lived download URL", fileDownloadUrlResponseSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const previewRoute = createRoute({
  method: "get",
  path: "/api/attachment-examples/{recordNo}/{field}/{fileId}/preview-url",
  tags: ["Attachment examples"],
  summary: "Get attachment preview URL",
  description: "Preview an attachment of a readable example record",
  request: { params: attachmentDownloadParamSchema },
  responses: {
    200: jsonResponse("Controlled short-lived preview URL", filePreviewUrlResponseSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

export const attachmentExampleRouteContracts = [
  listCandidatesRoute,
  createExampleRoute,
  getExampleRoute,
  updateExampleRoute,
  deleteExampleRoute,
  downloadRoute,
  previewRoute,
];

export function createAttachmentExampleRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createAttachmentExampleService(runtime.db);
  router.openapi(
    {
      ...listCandidatesRoute,
      middleware: runtime.protect({ permission: FILE_SELECTION_PERMISSIONS }),
    },
    async (c) =>
      c.json(
        await service.candidates(
          c.req.valid("param").field,
          c.req.valid("query"),
          requireAuthzContext(c),
        ),
        200,
      ),
  );
  router.openapi(
    {
      ...createExampleRoute,
      middleware: runtime.protect({
        permission: attachmentExample.createPermission,
        audit: "example:attachment:create",
      }),
    },
    async (c) => c.json(await service.create(c.req.valid("json"), requireAuthzContext(c)), 201),
  );
  router.openapi(
    {
      ...getExampleRoute,
      middleware: runtime.protect({ permission: attachmentExample.readPermission }),
    },
    async (c) =>
      c.json(await service.get(c.req.valid("param").recordNo, requireAuthzContext(c)), 200),
  );
  router.openapi(
    {
      ...updateExampleRoute,
      middleware: runtime.protect({
        permission: attachmentExample.updatePermission,
        audit: "example:attachment:update",
      }),
    },
    async (c) =>
      c.json(
        await service.update(
          c.req.valid("param").recordNo,
          c.req.valid("json"),
          requireAuthzContext(c),
        ),
        200,
      ),
  );
  router.openapi(
    {
      ...deleteExampleRoute,
      middleware: runtime.protect({
        permission: attachmentExample.deletePermission,
        audit: "example:attachment:delete",
      }),
    },
    async (c) =>
      c.json(await service.remove(c.req.valid("param").recordNo, requireAuthzContext(c)), 200),
  );
  router.openapi(
    {
      ...downloadRoute,
      middleware: runtime.protect({
        permission: [attachmentExample.readPermission, PERMISSIONS.SYSTEM_FILE_DOWNLOAD],
        audit: "system:file:download",
        rateTier: "general",
      }),
    },
    async (c) => {
      const { recordNo, field, fileId } = c.req.valid("param");
      const result = await runtime.fileStorage.createControlledDownloadUrl(
        fileId,
        requireAuthzContext(c),
        {
          attachment: { entityType: attachmentExample.entityType, recordNo, field },
        },
      );
      return c.json(result, 200);
    },
  );
  router.openapi(
    {
      ...previewRoute,
      middleware: runtime.protect({
        permission: [attachmentExample.readPermission, PERMISSIONS.SYSTEM_FILE_DOWNLOAD],
        audit: "system:file:preview",
        rateTier: "general",
      }),
    },
    async (c) => {
      const { recordNo, field, fileId } = c.req.valid("param");
      const result = await runtime.fileStorage.createControlledPreviewUrl(
        fileId,
        requireAuthzContext(c),
        { entityType: attachmentExample.entityType, recordNo, field },
      );
      c.header("Cache-Control", "no-store");
      return c.json(result, 200);
    },
  );
  return router;
}
