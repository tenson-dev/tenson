import { createRoute, z } from "@hono/zod-openapi";
import { PERMISSIONS } from "@tenson/shared";
import Papa from "papaparse";

import { createOpenAPIApp, errorResponses, jsonResponse } from "../../../lib/http/openapi";
import type { ApiRuntime } from "../../../lib/runtime/api";
import { requireAuthContext } from "../../../middlewares/auth";
import { buildAttachmentContentDisposition } from "../../storage/transport/s3";
import {
  detailSchema,
  diagnosticHealthSchema,
  historyQuery,
  historySchema,
  inspectionParams,
  inspectionSchema,
  orphanSampleSchema,
  snapshotSchema,
} from "./schema";

const health = createRoute({
  method: "get",
  path: "/api/monitor/diagnostics/health",
  tags: ["Monitor"],
  summary: "Check dependency health",
  description: "Check live dependency health probes",
  responses: {
    200: jsonResponse("Dependency health probes", diagnosticHealthSchema),
    ...errorResponses(401, 403),
  },
});

const history = createRoute({
  method: "get",
  path: "/api/monitor/diagnostics/storage-inspections",
  tags: ["Monitor"],
  summary: "List storage inspection reports",
  request: { query: historyQuery },
  responses: {
    200: jsonResponse("Inspection history", historySchema),
    ...errorResponses(400, 401, 403),
  },
});
const trigger = createRoute({
  method: "post",
  path: "/api/monitor/diagnostics/storage-inspections",
  tags: ["Monitor"],
  summary: "Trigger storage inspection",
  description: "Queue a read-only storage inspection",
  responses: {
    202: jsonResponse("Pending inspection", inspectionSchema),
    ...errorResponses(401, 403, 409, 503),
  },
});
const detail = createRoute({
  method: "get",
  path: "/api/monitor/diagnostics/storage-inspections/{id}",
  tags: ["Monitor"],
  summary: "Get storage inspection",
  description: "Read an inspection and its orphan sample",
  request: { params: inspectionParams },
  responses: {
    200: jsonResponse("Inspection report", detailSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});
const sample = createRoute({
  method: "get",
  path: "/api/monitor/diagnostics/storage-inspections/{id}/export",
  tags: ["Monitor"],
  summary: "Export orphan sample",
  description: "Download sampled orphan metadata",
  request: {
    params: inspectionParams,
    query: z.object({ format: z.enum(["json", "csv"]).default("json") }),
  },
  responses: {
    200: {
      description: "Orphan sample",
      content: {
        "application/json": { schema: orphanSampleSchema },
        "text/csv": { schema: z.string() },
      },
    },
    ...errorResponses(400, 401, 403, 404),
  },
});
const snapshot = createRoute({
  method: "post",
  path: "/api/monitor/diagnostics/snapshot",
  tags: ["Monitor"],
  summary: "Download diagnostic snapshot",
  description: "Download a redacted diagnostic snapshot",
  responses: {
    200: jsonResponse("Diagnostic snapshot", snapshotSchema),
    ...errorResponses(401, 403, 503),
  },
});
export const diagnosticsRouteContracts = [health, history, trigger, detail, sample, snapshot];

export function createDiagnosticsRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = runtime.storageInspections;
  const view = PERMISSIONS.MONITOR_DIAGNOSTICS_VIEW;
  const download = PERMISSIONS.MONITOR_DIAGNOSTICS_EXPORT;
  const inspect = PERMISSIONS.MONITOR_DIAGNOSTICS_INSPECT;
  const read = runtime.protect({ permission: view });
  router.openapi({ ...health, middleware: read }, async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await runtime.diagnosticHealth(), 200);
  });
  router.openapi({ ...history, middleware: read }, async (c) =>
    c.json(await service.list(c.req.valid("query")), 200),
  );
  router.openapi(
    {
      ...trigger,
      middleware: runtime.protect({
        permission: inspect,
        rateTier: "sensitive",
        audit: { action: inspect, omitRequestBody: true },
      }),
    },
    async (c) => c.json(await service.trigger(requireAuthContext(c).userId), 202),
  );
  router.openapi({ ...detail, middleware: read }, async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json(await service.detail(c.req.valid("param").id), 200);
  });
  router.openapi(
    {
      ...sample,
      middleware: runtime.protect({
        permission: [view, download],
        audit: { action: "monitor:diagnostics:export-orphans", omitRequestBody: true },
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const { format } = c.req.valid("query");
      const { orphanSample } = await service.detail(id);
      c.header("Cache-Control", "no-store");
      c.header(
        "Content-Disposition",
        buildAttachmentContentDisposition(`tenson-orphans-${id}.${format}`),
      );
      if (format === "json") return c.json(orphanSample, 200);
      const csv = Papa.unparse(
        {
          fields: ["key", "sizeBytes", "lastModified"],
          data: orphanSample.map((item) => [item.key, item.sizeBytes, item.lastModified]),
        },
        { escapeFormulae: true },
      );
      return c.body(csv, 200, { "Content-Type": "text/csv; charset=utf-8" });
    },
  );
  router.openapi(
    {
      ...snapshot,
      middleware: runtime.protect({
        permission: download,
        rateTier: "sensitive",
        audit: { action: download, omitRequestBody: true },
      }),
    },
    async (c) => {
      const report = await runtime.diagnosticSnapshot();
      c.header("Cache-Control", "no-store");
      c.header(
        "Content-Disposition",
        buildAttachmentContentDisposition(
          `tenson-diagnostic-snapshot-${Date.parse(report.meta.generatedAt)}.json`,
        ),
      );
      return c.json(report, 200);
    },
  );
  return router;
}
