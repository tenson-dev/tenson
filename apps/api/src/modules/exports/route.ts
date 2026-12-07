import { createRoute } from "@hono/zod-openapi";
import { ERROR_CODES } from "@workspace/shared";

import { createOpenAPIApp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { requireAuthzContext } from "../../middlewares/auth";
import {
  exportDownloadUrlResponseSchema,
  exportJobIdParamSchema,
  listExportJobsQuerySchema,
  listExportJobsResponseSchema,
} from "./schema";

export function createExportsRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();

  const listMyExportsRoute = createRoute({
    method: "get",
    path: "/api/exports",
    tags: ["Exports"],
    summary: "List Export Jobs initiated by the current authenticated User",
    middleware: runtime.protect({ rateTier: "general" }),
    request: { query: listExportJobsQuerySchema },
    responses: {
      200: {
        description: "Paginated Export Jobs owned by the current User",
        content: {
          "application/json": {
            schema: listExportJobsResponseSchema,
          },
        },
      },
      ...errorResponses(401),
    },
  });

  const getExportDownloadUrlRoute = createRoute({
    method: "get",
    path: "/api/exports/{id}/download-url",
    tags: ["Exports"],
    summary: "Issue a fresh short-lived presigned GET URL for an owned completed Export Job",
    middleware: runtime.protect({
      audit: "system:export:download",
      rateTier: "general",
    }),
    request: { params: exportJobIdParamSchema },
    responses: {
      200: {
        description: "Controlled short-lived download URL for the Export Job artifact",
        content: {
          "application/json": {
            schema: exportDownloadUrlResponseSchema,
          },
        },
      },
      ...errorResponses(400, 401, 403, 404, 409),
    },
  });

  router.openapi(listMyExportsRoute, async (c) => {
    const actor = requireAuthzContext(c);
    const query = c.req.valid("query");
    const result = await runtime.exportsModule.service.listMyExports(query, actor.userId);
    return c.json(result, 200);
  });

  router.openapi(getExportDownloadUrlRoute, async (c) => {
    const actor = requireAuthzContext(c);
    const { id } = c.req.valid("param");
    const result = await runtime.exportsModule.service.createOwnedDownloadUrl(id, actor);
    return c.json(result, 200);
  });

  // Controlled authenticated redirect endpoint used by SSE toast `downloadUrl` so raw presigned URLs
  // are never leaked over Redis Pub/Sub and always respect live ownership & expiration checks.
  router.use(
    "/api/exports/:id/download",
    ...runtime.protect({
      audit: "system:export:download",
      rateTier: "general",
    }),
  );
  router.get("/api/exports/:id/download", async (c) => {
    const actor = requireAuthzContext(c);
    const parsed = exportJobIdParamSchema.safeParse({ id: c.req.param("id") });
    if (!parsed.success) {
      return c.json(
        {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: "无效的导出任务 ID",
          requestId: c.get("requestId"),
        },
        400,
      );
    }

    const download = await runtime.exportsModule.service.createOwnedDownloadUrl(
      parsed.data.id,
      actor,
    );
    c.header("Cache-Control", "no-store");
    return c.redirect(download.downloadUrl, 302);
  });

  return router;
}
