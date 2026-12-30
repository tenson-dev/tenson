import { createRoute } from "@hono/zod-openapi";
import { FILE_SELECTION_PERMISSIONS, PERMISSIONS } from "@tenson/shared";

import { getRequestPreferences } from "../../lib/http/i18n";
import {
  errorResponses,
  createOpenAPIApp,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthzContext } from "../../middlewares/auth";
import { getFileDetail, listFiles } from "./management";
import {
  fileDeletionSchema,
  fileDetailSchema,
  fileDownloadUrlResponseSchema,
  fileIdParamSchema,
  fileItemSchema,
  filePreviewUrlResponseSchema,
  listFilesQuerySchema,
  listFilesResponseSchema,
  presignUploadBodySchema,
  presignUploadResponseSchema,
} from "./schema";

const listFilesRoute = createRoute({
  method: "get",
  path: "/api/files",
  tags: ["Files"],
  summary: "List files",
  description: "List visible standalone files and business attachments",
  request: { query: listFilesQuerySchema },
  responses: {
    200: jsonResponse("Visible files and their business references", listFilesResponseSchema),
    ...errorResponses(400, 401, 403),
  },
});

const getFileDetailRoute = createRoute({
  method: "get",
  path: "/api/files/{id}",
  tags: ["Files"],
  summary: "Get file detail",
  description: "Get file metadata and its visible business references",
  request: { params: fileIdParamSchema },
  responses: {
    200: jsonResponse("File details and readable records", fileDetailSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const deleteFileRoute = createRoute({
  method: "delete",
  path: "/api/files/{id}",
  tags: ["Files"],
  summary: "Delete file",
  description: "Delete an unreferenced standalone file",
  request: { params: fileIdParamSchema },
  responses: {
    202: jsonResponse("File removed from file management", fileDeletionSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const presignUploadRoute = createRoute({
  method: "post",
  path: "/api/files/presign-upload",
  tags: ["Files"],
  summary: "Presign file upload",
  description: "Issue a short-lived presigned PUT URL for private object storage upload",
  request: {
    body: requiredJsonBody(presignUploadBodySchema),
  },
  responses: {
    201: jsonResponse("Presigned upload metadata", presignUploadResponseSchema),
    ...errorResponses(400, 401, 403, 503),
  },
});

const confirmUploadRoute = createRoute({
  method: "post",
  path: "/api/files/{id}/confirm",
  tags: ["Files"],
  summary: "Confirm file upload",
  description: "Validate uploaded content and return its availability or pending scan status",
  request: {
    params: fileIdParamSchema,
  },
  responses: {
    200: jsonResponse("Confirmed file metadata", fileItemSchema),
    ...errorResponses(400, 401, 403, 404, 409, 503),
  },
});

const uploadStatusRoute = createRoute({
  method: "get",
  path: "/api/files/{id}/upload-status",
  tags: ["Files"],
  summary: "Get upload status",
  description: "Check whether a confirmed upload has passed its scan",
  request: { params: fileIdParamSchema },
  responses: {
    200: jsonResponse("Current upload status", fileItemSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const getDownloadUrlRoute = createRoute({
  method: "get",
  path: "/api/files/{id}/download-url",
  tags: ["Files"],
  summary: "Get file download URL",
  description: "Issue a short-lived presigned GET URL after Permission and Data Scope verification",
  request: {
    params: fileIdParamSchema,
  },
  responses: {
    200: jsonResponse("Controlled short-lived download URL", fileDownloadUrlResponseSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const getPreviewUrlRoute = createRoute({
  method: "get",
  path: "/api/files/{id}/preview-url",
  tags: ["Files"],
  summary: "Get file preview URL",
  description: "Issue a preview URL for a readable file in file management",
  request: {
    params: fileIdParamSchema,
  },
  responses: {
    200: jsonResponse("Controlled short-lived preview URL", filePreviewUrlResponseSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

export const storageRouteContracts = [
  listFilesRoute,
  getFileDetailRoute,
  deleteFileRoute,
  presignUploadRoute,
  confirmUploadRoute,
  uploadStatusRoute,
  getDownloadUrlRoute,
  getPreviewUrlRoute,
];

export function createStorageRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = runtime.fileStorage;

  router.openapi(
    {
      ...listFilesRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_FILE_LIST }),
    },
    async (c) =>
      c.json(
        await listFiles(
          runtime.db,
          requireAuthzContext(c),
          c.req.valid("query"),
          getRequestPreferences(c).locale,
          service.references,
          runtime.enableDemoModules,
        ),
        200,
      ),
  );

  router.openapi(
    {
      ...getFileDetailRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_FILE_LIST }),
    },
    async (c) =>
      c.json(
        await getFileDetail(
          runtime.db,
          requireAuthzContext(c),
          c.req.valid("param").id,
          getRequestPreferences(c).locale,
          service.references,
          runtime.enableDemoModules,
        ),
        200,
      ),
  );

  router.openapi(
    {
      ...deleteFileRoute,
      middleware: runtime.protect({
        permission: [PERMISSIONS.SYSTEM_FILE_LIST, PERMISSIONS.SYSTEM_FILE_DELETE],
        audit: "system:file:delete",
      }),
    },
    async (c) =>
      c.json(
        await service.deleteStandaloneFile(c.req.valid("param").id, requireAuthzContext(c)),
        202,
      ),
  );

  router.openapi(
    {
      ...presignUploadRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_FILE_UPLOAD,
        audit: "system:file:presign-upload",
      }),
    },
    async (c) => {
      const actor = requireAuthzContext(c);
      const body = c.req.valid("json");
      const result = await service.createPresignedUpload(body, actor);
      return c.json(result, 201);
    },
  );

  router.openapi(
    {
      ...confirmUploadRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_FILE_UPLOAD,
        audit: "system:file:confirm-upload",
      }),
    },
    async (c) => {
      const actor = requireAuthzContext(c);
      const { id } = c.req.valid("param");
      const result = await service.confirmUpload(id, actor);
      return c.json(result, 200);
    },
  );

  router.openapi(
    {
      ...uploadStatusRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_FILE_UPLOAD }),
    },
    async (c) => {
      const file = await service.getUploadStatus(c.req.valid("param").id, requireAuthzContext(c));
      c.header("Cache-Control", "no-store");
      return c.json(file, 200);
    },
  );

  router.openapi(
    {
      ...getDownloadUrlRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
        audit: "system:file:download",
        rateTier: "general",
      }),
    },
    async (c) => {
      const actor = requireAuthzContext(c);
      const { id } = c.req.valid("param");
      const result = await service.createControlledDownloadUrl(id, actor);
      return c.json(result, 200);
    },
  );

  router.openapi(
    {
      ...getPreviewUrlRoute,
      middleware: runtime.protect({
        permission: FILE_SELECTION_PERMISSIONS,
        audit: "system:file:preview",
        rateTier: "general",
      }),
    },
    async (c) => {
      const actor = requireAuthzContext(c);
      const { id } = c.req.valid("param");
      const result = await service.createControlledPreviewUrl(id, actor);
      c.header("Cache-Control", "no-store");
      return c.json(result, 200);
    },
  );

  return router;
}
