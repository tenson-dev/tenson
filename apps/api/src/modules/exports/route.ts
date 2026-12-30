import { Readable } from "node:stream";

import { createRoute, z } from "@hono/zod-openapi";
import { ERROR_CODES, MAX_EXPORT_SELECTED_IDS, XLSX_MIME_TYPE } from "@tenson/shared";

import { jsonHttpError } from "../../lib/errors";
import { getRequestPreferences } from "../../lib/http/i18n";
import {
  errorResponses,
  createOpenAPIApp,
  jsonResponse,
  requiredJsonBody,
} from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthzContext } from "../../middlewares/auth";
import { buildAttachmentContentDisposition } from "../storage";
import type { ExportEndpoint } from "./registry";
import {
  createExportSchemas,
  exportDownloadUrlResponseSchema,
  exportJobIdParamSchema,
  listExportJobsQuerySchema,
} from "./schema";

export const getExportDownloadUrlRoute = createRoute({
  method: "get",
  path: "/api/exports/{id}/download-url",
  tags: ["Exports"],
  summary: "Download export",
  description: "Issue a fresh short-lived presigned GET URL for an owned completed Export Job",
  request: { params: exportJobIdParamSchema },
  responses: {
    200: jsonResponse(
      "Controlled short-lived download URL for the Export Job artifact",
      exportDownloadUrlResponseSchema,
    ),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

export function createExportContracts(endpoints: readonly ExportEndpoint[]) {
  const { acceptedExportSchema, listExportJobsResponseSchema } = createExportSchemas(
    endpoints.map(({ bizType }) => bizType),
  );
  const operations = endpoints.map((endpoint) => ({
    endpoint,
    contract: createExportContract(endpoint),
  }));
  function createExportContract(endpoint: ExportEndpoint) {
    return createRoute({
      method: "post",
      path: endpoint.path,
      tags: [endpoint.tag],
      summary: "Export to Excel",
      description: "Export authorized records as an Excel workbook",
      request: { body: requiredJsonBody(endpoint.requestSchema) },
      responses: {
        200: {
          description: "Excel workbook",
          content: { [XLSX_MIME_TYPE]: { schema: z.string().openapi({ format: "binary" }) } },
          headers: {
            "Content-Disposition": { schema: { type: "string" } },
            "X-Export-Total-Rows": { schema: { type: "integer" } },
          },
        },
        202: jsonResponse("Export Job accepted", acceptedExportSchema),
        ...errorResponses(400, 401, 403, 409, 503),
      },
    });
  }

  const listMyExportsRoute = createRoute({
    method: "get",
    path: "/api/exports",
    tags: ["Exports"],
    summary: "List export jobs",
    description: "List Export Jobs initiated by the current authenticated User",
    request: { query: listExportJobsQuerySchema },
    responses: {
      200: jsonResponse(
        "Paginated Export Jobs owned by the current User",
        listExportJobsResponseSchema,
      ),
      ...errorResponses(401),
    },
  });

  return {
    listMyExportsRoute,
    operations,
    contracts: [
      listMyExportsRoute,
      getExportDownloadUrlRoute,
      ...operations.map(({ contract }) => contract),
    ],
  };
}

export function createExportRoutes(endpoints: readonly ExportEndpoint[]) {
  const { listMyExportsRoute, operations, contracts } = createExportContracts(endpoints);
  return {
    contracts,
    bind: createExportsRoute,
  };

  function createExportsRoute(runtime: ApiRuntime) {
    const router = createOpenAPIApp();

    for (const { endpoint, contract } of operations) {
      router.openapi(
        {
          ...contract,
          middleware: runtime.protect({
            permission: endpoint.permission,
            audit: { action: endpoint.permission, omitRequestBody: true },
          }),
        },
        async (c) => {
          const result = await runtime.exportsModule.service.executeExport(
            endpoint.bizType,
            c.req.valid("json"),
            requireAuthzContext(c),
            getRequestPreferences(c),
          );
          if (result.mode === "async") return c.json(result, 202);
          return c.newResponse(Readable.toWeb(result.stream) as ReadableStream<Uint8Array>, 200, {
            "Content-Type": XLSX_MIME_TYPE,
            "Content-Disposition": buildAttachmentContentDisposition(result.fileName),
            "Cache-Control": "no-store",
            "X-Export-Total-Rows": String(result.totalRows),
          });
        },
        (result, c) => {
          if (
            !result.success &&
            result.error.issues.some(
              (issue) => issue.code === "too_big" && issue.path.join(".") === "rows.ids",
            )
          ) {
            return jsonHttpError(
              c,
              400,
              ERROR_CODES.VALIDATION_ERROR,
              "errors.exportSelectionLimit",
              {
                maxSelectedIds: MAX_EXPORT_SELECTED_IDS,
              },
            );
          }
          return router.defaultHook?.(result, c);
        },
      );
    }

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
}
