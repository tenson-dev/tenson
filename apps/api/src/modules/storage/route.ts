import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@workspace/shared";

import { createOpenAPIApp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { requireAuthzContext } from "../../middlewares/auth";
import {
  fileDownloadUrlResponseSchema,
  fileIdParamSchema,
  fileItemSchema,
  presignUploadBodySchema,
  presignUploadResponseSchema,
} from "./schema";
import { createFileStorageService } from "./service";

export function createStorageRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createFileStorageService({
    db: runtime.db,
    storage: runtime.objectStorage,
  });

  const presignUploadRoute = createRoute({
    method: "post",
    path: "/api/files/presign-upload",
    tags: ["Files"],
    summary: "Issue a short-lived presigned PUT URL for private object storage upload",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_FILE_UPLOAD,
      audit: "system:file:presign-upload",
    }),
    request: {
      body: {
        required: true,
        content: {
          "application/json": {
            schema: presignUploadBodySchema,
          },
        },
      },
    },
    responses: {
      201: {
        description: "Presigned upload metadata",
        content: {
          "application/json": {
            schema: presignUploadResponseSchema,
          },
        },
      },
      ...errorResponses(400, 401, 403),
    },
  });

  const confirmUploadRoute = createRoute({
    method: "post",
    path: "/api/files/{id}/confirm",
    tags: ["Files"],
    summary: "Verify uploaded object via HeadObject and mark file record ready",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_FILE_UPLOAD,
      audit: "system:file:confirm-upload",
    }),
    request: {
      params: fileIdParamSchema,
    },
    responses: {
      200: {
        description: "Confirmed file metadata",
        content: {
          "application/json": {
            schema: fileItemSchema,
          },
        },
      },
      ...errorResponses(400, 401, 403, 404, 409),
    },
  });

  const getDownloadUrlRoute = createRoute({
    method: "get",
    path: "/api/files/{id}/download-url",
    tags: ["Files"],
    summary: "Issue a short-lived presigned GET URL after Permission and Data Scope verification",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_FILE_DOWNLOAD,
      audit: "system:file:download",
      rateTier: "general",
    }),
    request: {
      params: fileIdParamSchema,
    },
    responses: {
      200: {
        description: "Controlled short-lived download URL",
        content: {
          "application/json": {
            schema: fileDownloadUrlResponseSchema,
          },
        },
      },
      ...errorResponses(400, 401, 403, 404, 409),
    },
  });

  router.openapi(presignUploadRoute, async (c) => {
    const actor = requireAuthzContext(c);
    const body = c.req.valid("json");
    const result = await service.createPresignedUpload(body, actor);
    return c.json(result, 201);
  });

  router.openapi(confirmUploadRoute, async (c) => {
    const actor = requireAuthzContext(c);
    const { id } = c.req.valid("param");
    const result = await service.confirmUpload(id, actor);
    return c.json(result, 200);
  });

  router.openapi(getDownloadUrlRoute, async (c) => {
    const actor = requireAuthzContext(c);
    const { id } = c.req.valid("param");
    const result = await service.createControlledDownloadUrl(id, actor);
    return c.json(result, 200);
  });

  return router;
}
