import { createRoute, z } from "@hono/zod-openapi";
import {
  ERROR_CODES,
  DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES,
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
import { createImportService, type ImportDefinition } from "./service";

const binary = z.string().openapi({ format: "binary" });
const success = z.object(importSuccessSchema.shape).openapi("ImportSuccess");
const failure = z.object(importValidationFailureSchema.shape).openapi("ImportValidationFailure");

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
    summary: "Validate and import an Excel workbook atomically",
    request: {
      body: {
        required: true,
        content: {
          "multipart/form-data": {
            schema: z.object({ file: binary, conflictPolicy: conflictPolicy.optional() }),
          },
        },
      },
    },
    responses: {
      200: jsonResponse("Committed import", success),
      422: jsonResponse("Validation failed, no records changed", failure),
      ...errorResponses(400, 401, 403, 409, 413),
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
    report,
    conflictPolicy,
    contracts: [template, submit, report] as const,
  };
}

export function createImportRoutes<Key extends string, Input, Target extends ImportTarget<Key>>(
  definition: ImportDefinition<Key, Input, Target>,
) {
  const { permission } = definition;
  const { template, submit, report, conflictPolicy, contracts } = createImportContracts(definition);
  return {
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
          const result = await service.submit(file, policy.data, actor, getRequestPreferences(c));
          return "code" in result ? c.json(result, 422) : c.json(result, 200);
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
