import { createRoute, z } from "@hono/zod-openapi";
import {
  ERROR_CODES,
  DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES,
  importJobAcceptedSchema,
  importJobStatusSchema,
  importSuccessSchema,
  importValidationFailureSchema,
  XLSX_MIME_TYPE,
} from "@workspace/shared";
import { every } from "hono/combine";

import { DomainError } from "../../lib/errors";
import { getRequestPreferences } from "../../lib/i18n";
import { createOpenAPIApp, errorResponses, jsonResponse } from "../../lib/openapi";
import type { ApiRuntime } from "../../lib/runtime";
import { requireAuthzContext } from "../../middlewares/auth";
import { buildAttachmentContentDisposition } from "../storage";
import { fileDownloadUrlResponseSchema } from "../storage/schema";
import type { ImportTarget } from "./matching";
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
    summary: "Download the Excel import template and instructions",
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
    summary:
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
  const status = createRoute({
    method: "get",
    path: `${path}/jobs/{jobId}`,
    tags,
    summary: "Inspect the status and progress of an owned asynchronous import job",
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
    summary: "Issue a short-lived download URL for an owned import error report",
    request: { params: z.object({ fileId: z.coerce.number().int().positive() }) },
    responses: {
      200: jsonResponse("Import error report download URL", fileDownloadUrlResponseSchema),
      ...errorResponses(400, 401, 403, 404, 409),
    },
  });
  return {
    template,
    submit,
    status,
    report,
    conflictPolicy,
    contracts: [template, submit, status, report] as const,
  };
}

export function createImportRoutes<Key extends string, Input, Target extends ImportTarget<Key>>(
  definition: ImportDefinition<Key, Input, Target>,
) {
  const { permission } = definition;
  const { template, submit, status, report, conflictPolicy, contracts } =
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
          ...runtime.protect({ permission, audit: { action: permission, omitRequestBody: true } }),
        ),
        async (c) => {
          const actor = requireAuthzContext(c);
          let form: FormData;
          try {
            form = await c.req.formData();
          } catch {
            throw DomainError.badRequest("errors.importMultipartRequired");
          }
          const files = form.getAll("file");
          const file = files[0];
          if (
            files.length !== 1 ||
            !(file instanceof File) ||
            Array.from(form.values()).some((value) => value instanceof File && value !== file)
          ) {
            throw DomainError.badRequest("errors.importFileRequired");
          }
          if (file.size > DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES) {
            throw new DomainError(413, ERROR_CODES.VALIDATION_ERROR, "validation.xlsxSizeLimit", {
              maxMb: DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES / 1024 / 1024,
            });
          }
          const submittedPolicies = form.getAll("conflictPolicy");
          const policy = conflictPolicy.safeParse(submittedPolicies[0] ?? "error");
          if (submittedPolicies.length > 1 || !policy.success) {
            throw DomainError.badRequest("errors.importPolicyUnsupported");
          }
          const submittedModes = form.getAll("mode");
          const modeParsed = importModeSchema.safeParse(submittedModes[0] ?? "auto");
          if (submittedModes.length > 1 || !modeParsed.success) {
            throw DomainError.badRequest("errors.badRequest");
          }
          const preferences = getRequestPreferences(c);
          if (service.shouldUseAsync(file.size, modeParsed.data)) {
            const queued = await service.submitAsync(file, policy.data, actor, preferences);
            return c.json(queued, 202);
          }
          const result = await service.submit(file, policy.data, actor, preferences);
          return "code" in result ? c.json(result, 422) : c.json(result, 200);
        },
      );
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
