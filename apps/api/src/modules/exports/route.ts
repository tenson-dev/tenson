import { createRoute } from "@hono/zod-openapi";
import { ERROR_CODES } from "@workspace/shared";

import { jsonHttpError } from "../../lib/errors";
import { errorResponses, createOpenAPIApp, jsonResponse } from "../../lib/openapi";
import type { ApiRuntime } from "../../lib/runtime";
import { requireAuthzContext } from "../../middlewares/auth";
import {
  exportDownloadUrlResponseSchema,
  exportJobIdParamSchema,
  listExportJobsQuerySchema,
  listExportJobsResponseSchema,
} from "./schema";

const listMyExportsRoute = createRoute({
  method: "get",
  path: "/api/exports",
  tags: ["Exports"],
  summary: "List Export Jobs initiated by the current authenticated User",
  request: { query: listExportJobsQuerySchema },
  responses: {
    200: jsonResponse(
      "Paginated Export Jobs owned by the current User",
      listExportJobsResponseSchema,
    ),
    ...errorResponses(401),
  },
});

const getExportDownloadUrlRoute = createRoute({
  method: "get",
  path: "/api/exports/{id}/download-url",
  tags: ["Exports"],
  summary: "Issue a fresh short-lived presigned GET URL for an owned completed Export Job",
  request: { params: exportJobIdParamSchema },
  responses: {
    200: jsonResponse(
      "Controlled short-lived download URL for the Export Job artifact",
      exportDownloadUrlResponseSchema,
    ),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

export const exportsRouteContracts = [listMyExportsRoute, getExportDownloadUrlRoute];

export function createExportsRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();

  router.openapi(
    { ...listMyExportsRoute, middleware: runtime.protect({ rateTier: "general" }) },
    async (c) => {
      const actor = requireAuthzContext(c);
      const query = c.req.valid("query");
      const result = await runtime.exportsModule.service.listMyExports(query, actor.userId);
      return c.json(result, 200);
    },
  );

  router.openapi(
    {
      ...getExportDownloadUrlRoute,
      middleware: runtime.protect({
        audit: "system:export:download",
        rateTier: "general",
      }),
    },
    async (c) => {
      const actor = requireAuthzContext(c);
      const { id } = c.req.valid("param");
      const result = await runtime.exportsModule.service.createOwnedDownloadUrl(id, actor);
      return c.json(result, 200);
    },
  );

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
      return jsonHttpError(c, 400, ERROR_CODES.VALIDATION_ERROR, "errors.exportJobIdInvalid");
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
