import { createRoute, z } from "@hono/zod-openapi";
import {
  DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES,
  importJobAcceptedSchema,
  importJobStatusSchema,
  importSuccessSchema,
  importValidationFailureSchema,
  MAX_IMPORT_BODY_SIZE_BYTES,
  XLSX_MIME_TYPE,
} from "@tenson/shared";
import { every } from "hono/combine";

import { DomainError } from "../../lib/errors";
import { getRequestPreferences } from "../../lib/http/i18n";
import { paginationQueryFields } from "../../lib/http/list-query";
import { createOpenAPIApp, errorResponses, jsonResponse } from "../../lib/http/openapi";
import type { ApiRuntime } from "../../lib/runtime/api";
import { requireAuthzContext } from "../../middlewares/auth";
import { buildAttachmentContentDisposition } from "../storage";
import { fileDownloadUrlResponseSchema } from "../storage/schema";
import { assertImportDefinition } from "./engine";
import type { ImportTarget } from "./matching";
import { parseStreamingImportMultipart } from "./multipart";
import { type AnyImportDefinition, createImportService, type ImportDefinition } from "./service";

const binary = z.string().openapi({ format: "binary" });
const success = z.object(importSuccessSchema.shape).openapi("ImportSuccess");
const accepted = z.object(importJobAcceptedSchema.shape).openapi("ImportJobAccepted");
const jobStatus = z.object(importJobStatusSchema.shape).openapi("ImportJobStatus");
const failure = z.object(importValidationFailureSchema.shape).openapi("ImportValidationFailure");
const importModeSchema = z.enum(["auto", "sync", "async"]);

export function createImportContracts({
  path,
  tag,
  policies,
}: Pick<ImportDefinition<string, unknown>, "path" | "tag" | "policies">) {
  const conflictPolicy = z.enum(policies);
  const tags = [tag];
  const template = createRoute({
    method: "get",
    path: `${path}/template`,
    tags,
    summary: "Download import template",
    description: "Download the Excel import template and instructions",
    responses: {
      200: {
        description: "Excel workbook",
        content: { [XLSX_MIME_TYPE]: { schema: binary } },
        headers: { "Content-Disposition": { schema: { type: "string" as const } } },
      },
      ...errorResponses(401, 403),
    },
  });
  const submit = createRoute({
    method: "post",
    path,
    tags,
    summary: "Import from Excel",
    description:
      "Validate and import an Excel workbook (synchronous for small batches, asynchronous BullMQ streaming for large batches or mode=async)",
    request: {
      body: {
        required: true,
        content: {
          "multipart/form-data": {
            schema: z.object({
              file: binary,
              conflictPolicy: conflictPolicy.optional(),
              mode: importModeSchema.optional(),
            }),
          },
        },
      },
    },
    responses: {
      200: jsonResponse("Committed import", success),
      202: jsonResponse("Accepted for asynchronous streaming import", accepted),
      422: jsonResponse("Validation failed, no records changed", failure),
      ...errorResponses(400, 401, 403, 409, 413, 503),
    },
  });
  const history = createRoute({
    method: "get",
    path: `${path}/jobs`,
    tags,
    summary: "List import jobs",
    description: "List the current User's asynchronous imports",
    request: { query: z.object(paginationQueryFields()) },
    responses: {
      200: jsonResponse(
        "Import history",
        z.object({
          items: z.array(
            importJobStatusSchema.pick({
              jobId: true,
              fileName: true,
              status: true,
              createdAt: true,
              totalRows: true,
              processedRows: true,
              errorMessage: true,
              failedRowCount: true,
              errorCount: true,
              createdCount: true,
              updatedCount: true,
              skippedCount: true,
              errorReportFileId: true,
              errorReportUploadFailed: true,
            }),
          ),
          total: z.int(),
          page: z.int(),
          pageSize: z.int(),
        }),
      ),
      ...errorResponses(400, 401, 403),
    },
  });
  const status = createRoute({
    method: "get",
    path: `${path}/jobs/{jobId}`,
    tags,
    summary: "Get import job",
    description: "Inspect the status and progress of an owned asynchronous import job",
    request: { params: z.object({ jobId: z.coerce.number().int().positive() }) },
    responses: {
      200: jsonResponse("Asynchronous import job status", jobStatus),
      ...errorResponses(400, 401, 403, 404),
    },
  });
  const report = createRoute({
    method: "get",
    path: `${path}/error-reports/{fileId}/download-url`,
    tags,
    summary: "Get error report URL",
    description: "Issue a short-lived download URL for an owned import error report",
    request: { params: z.object({ fileId: z.coerce.number().int().positive() }) },
    responses: {
      200: jsonResponse("Import error report download URL", fileDownloadUrlResponseSchema),
      ...errorResponses(400, 401, 403, 404, 409),
    },
  });
  return {
    template,
    submit,
    history,
    status,
    report,
    conflictPolicy,
    contracts: [template, submit, history, status, report] as const,
  };
}

export function createImportRoutes<Key extends string, Input, Target extends ImportTarget<Key>>(
  definition: ImportDefinition<Key, Input, Target>,
) {
  assertImportDefinition(definition);
  const { permission } = definition;
  const { template, submit, history, status, report, conflictPolicy, contracts } =
    createImportContracts(definition);
  return {
    definition: definition as AnyImportDefinition,
    submit,
    contracts,
    bind: (runtime: ApiRuntime) => {
      const router = createOpenAPIApp();
      const service = createImportService(definition, runtime);

      // Native multipart parsing keeps duplicate file fields visible and the download binary.
      router.openAPIRegistry.registerPath(template);
      router.get(template.path, every(...runtime.protect({ permission })), async (c) => {
        const { buffer, fileName } = await service.generateTemplate(
          requireAuthzContext(c),
          getRequestPreferences(c).locale,
        );
        return c.newResponse(new Uint8Array(buffer), 200, {
          "Content-Type": XLSX_MIME_TYPE,
          "Content-Disposition": buildAttachmentContentDisposition(fileName),
          "Cache-Control": "no-store",
        });
      });
      router.openAPIRegistry.registerPath(submit);
      router.post(
        submit.path,
        every(
          ...runtime.protect({
            permission,
            cookieOnly: true,
            audit: { action: permission, omitRequestBody: true },
          }),
        ),
        async (c) => {
          const actor = requireAuthzContext(c);
          const parsed = await parseStreamingImportMultipart(c.req.raw, {
            maxFileSizeBytes: DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES,
            maxBodySizeBytes: MAX_IMPORT_BODY_SIZE_BYTES,
            spillThresholdBytes: service.asyncImportThresholdBytes,
          });
          try {
            const { fields, file } = parsed;
            const submittedPolicies = fields.get("conflictPolicy") ?? [];
            const policy = conflictPolicy.safeParse(submittedPolicies[0] ?? "error");
            if (submittedPolicies.length > 1 || !policy.success) {
              throw DomainError.badRequest("errors.importPolicyUnsupported");
            }
            const submittedModes = fields.get("mode") ?? [];
            const modeParsed = importModeSchema.safeParse(submittedModes[0] ?? "auto");
            if (submittedModes.length > 1 || !modeParsed.success) {
              throw DomainError.badRequest("errors.badRequest");
            }
            const preferences = getRequestPreferences(c);
            if (service.shouldUseAsync(file.size, modeParsed.data)) {
              const queued = await service.submitAsync(file, policy.data, actor, preferences);
              return c.json(queued, 202);
            }
            const syncFile = await file.toFile();
            const result = await service.submit(syncFile, policy.data, actor, preferences);
            return "code" in result ? c.json(result, 422) : c.json(result, 200);
          } finally {
            await parsed.cleanup();
          }
        },
      );
      router.openapi({ ...history, middleware: runtime.protect({ permission }) }, async (c) => {
        c.header("Cache-Control", "private, no-store");
        return c.json(await service.history(requireAuthzContext(c), c.req.valid("query")), 200);
      });
      router.openapi(
        {
          ...status,
          middleware: runtime.protect({ permission }),
        },
        async (c) => {
          const { jobId } = c.req.valid("param");
          const result = await service.getImportJob(jobId, requireAuthzContext(c));
          return c.json(result, 200);
        },
      );
      router.openapi(
        {
          ...report,
          middleware: runtime.protect({ permission, audit: permission + "-error-download" }),
        },
        async (c) => {
          const { fileId } = c.req.valid("param");
          const result = await service.createErrorReportDownloadUrl(fileId, requireAuthzContext(c));
          return c.json(result, 200);
        },
      );
      return router;
    },
  };
}
