import { Readable } from "node:stream";

import { createRoute } from "@hono/zod-openapi";
import { PERMISSIONS } from "@workspace/shared";

import { DomainError } from "../../lib/errors";
import { createOpenAPIApp } from "../../lib/openapi";
import { type ApiRuntime, errorResponses } from "../../lib/runtime";
import { recordAuditDiff } from "../../middlewares/audit";
import {
  requireAuthContext,
  requireAuthzContext,
  toCurrentSessionDto,
} from "../../middlewares/auth";
import {
  createExcelPassThroughStream,
  loadExcelDictTranslatorFromDb,
  XLSX_MIME_TYPE,
} from "../excel";
import { currentSessionResponseSchema } from "../sessions/schema";
import { buildAttachmentContentDisposition } from "../storage";
import { fileDownloadUrlResponseSchema } from "../storage/schema";
import {
  buildUserExportFileName,
  USER_EXPORT_COLUMNS,
  USER_EXPORT_DICT_CODES,
  USER_EXPORT_SHEET_NAME,
} from "./export";
import { createUserImportService, USER_IMPORT_TEMPLATE_FILE_NAME } from "./import";
import {
  createUserBodySchema,
  deleteUserResponseSchema,
  resetUserPasswordBodySchema,
  resetUserPasswordResponseSchema,
  updateUserBodySchema,
  updateUserStatusBodySchema,
  userExportQuerySchema,
  userIdParamSchema,
  userImportErrorFileIdParamSchema,
  userItemSchema,
  userListQuerySchema,
  userListResponseSchema,
  userPhoneRevealResponseSchema,
} from "./schema";
import { createUserService } from "./service";

export function createUsersRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const service = createUserService(
    runtime.db,
    runtime.authzService,
    runtime.sessionGovernance,
    runtime.fieldCryptoKeyRing,
  );
  const importService = createUserImportService({
    db: runtime.db,
    authzService: runtime.authzService,
    fieldCryptoKeyRing: runtime.fieldCryptoKeyRing,
    objectStorage: runtime.objectStorage,
  });

  const listUsersRoute = createRoute({
    method: "get",
    path: "/api/users",
    tags: ["Users"],
    summary: "Paginated User list filtered by Department subtree and five-level Data Scope",
    middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_USER_LIST }),
    request: { query: userListQuerySchema },
    responses: {
      200: {
        description: "Paginated Users",
        content: { "application/json": { schema: userListResponseSchema } },
      },
      ...errorResponses(401, 403),
    },
  });

  const getUserRoute = createRoute({
    method: "get",
    path: "/api/users/{id}",
    tags: ["Users"],
    summary: "Get User detail within caller's Data Scope",
    middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_USER_LIST }),
    request: { params: userIdParamSchema },
    responses: {
      200: {
        description: "User detail",
        content: { "application/json": { schema: userItemSchema } },
      },
      ...errorResponses(401, 403, 404),
    },
  });

  const getUserPhoneRoute = createRoute({
    method: "get",
    path: "/api/users/{id}/phone",
    tags: ["Users"],
    summary: "Reveal decrypted plaintext phone for a User within Data Scope (audited)",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_USER_VIEW_PHONE,
      rateTier: "sensitive",
      audit: "system:user:view-phone",
    }),
    request: { params: userIdParamSchema },
    responses: {
      200: {
        description: "Decrypted User phone",
        content: { "application/json": { schema: userPhoneRevealResponseSchema } },
      },
      ...errorResponses(401, 403, 404),
    },
  });

  const createUserRoute = createRoute({
    method: "post",
    path: "/api/users",
    tags: ["Users"],
    summary: "Create a User assigned to a required Department and Roles",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_USER_CREATE,
      audit: "system:user:create",
    }),
    request: {
      body: {
        required: true,
        content: { "application/json": { schema: createUserBodySchema } },
      },
    },
    responses: {
      201: {
        description: "Created User",
        content: { "application/json": { schema: userItemSchema } },
      },
      ...errorResponses(400, 401, 403, 409),
    },
  });

  const updateUserRoute = createRoute({
    method: "patch",
    path: "/api/users/{id}",
    tags: ["Users"],
    summary:
      "Update User profile, transfer Department, or reassign Roles with immediate authz refresh",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_USER_UPDATE,
      audit: "system:user:update",
    }),
    request: {
      params: userIdParamSchema,
      body: {
        required: true,
        content: { "application/json": { schema: updateUserBodySchema } },
      },
    },
    responses: {
      200: {
        description: "Updated User",
        content: { "application/json": { schema: userItemSchema } },
      },
      ...errorResponses(400, 401, 403, 404, 409),
    },
  });

  const updateUserStatusRoute = createRoute({
    method: "post",
    path: "/api/users/{id}/status",
    tags: ["Users"],
    summary: "Enable or disable (ban) a User with zero-delay Session revocation",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_USER_UPDATE,
      audit: "system:user:status",
    }),
    request: {
      params: userIdParamSchema,
      body: {
        required: true,
        content: { "application/json": { schema: updateUserStatusBodySchema } },
      },
    },
    responses: {
      200: {
        description: "Updated User status",
        content: { "application/json": { schema: userItemSchema } },
      },
      ...errorResponses(400, 401, 403, 404),
    },
  });

  const resetUserPasswordRoute = createRoute({
    method: "post",
    path: "/api/users/{id}/reset-password",
    tags: ["Users"],
    summary: "Reset a User's password via Better Auth server API",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_USER_RESET_PASSWORD,
      rateTier: "sensitive",
      audit: "system:user:reset-password",
    }),
    request: {
      params: userIdParamSchema,
      body: {
        required: true,
        content: { "application/json": { schema: resetUserPasswordBodySchema } },
      },
    },
    responses: {
      200: {
        description: "Password reset succeeded",
        content: { "application/json": { schema: resetUserPasswordResponseSchema } },
      },
      ...errorResponses(400, 401, 403, 404),
    },
  });

  const impersonateUserRoute = createRoute({
    method: "post",
    path: "/api/users/{id}/impersonate",
    tags: ["Users"],
    summary: "Start an audited Impersonation Session as the target User",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_USER_IMPERSONATE,
      rateTier: "sensitive",
      audit: "system:user:impersonate",
    }),
    request: { params: userIdParamSchema },
    responses: {
      200: {
        description: "Impersonation Session started",
        content: { "application/json": { schema: currentSessionResponseSchema } },
      },
      ...errorResponses(400, 401, 403, 404, 409),
    },
  });

  const deleteUserRoute = createRoute({
    method: "delete",
    path: "/api/users/{id}",
    tags: ["Users"],
    summary: "Delete a User within caller's Data Scope and immediately revoke Sessions",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_USER_DELETE,
      audit: "system:user:delete",
    }),
    request: { params: userIdParamSchema },
    responses: {
      200: {
        description: "Deleted User",
        content: { "application/json": { schema: deleteUserResponseSchema } },
      },
      ...errorResponses(400, 401, 403, 404),
    },
  });

  const getImportErrorReportDownloadUrlRoute = createRoute({
    method: "get",
    path: "/api/users/import/error-reports/{fileId}/download-url",
    tags: ["Users"],
    summary:
      "Issue a short-lived controlled presigned GET URL for an owned User import error report",
    middleware: runtime.protect({
      permission: PERMISSIONS.SYSTEM_USER_IMPORT,
      rateTier: "general",
      audit: "system:user:import-error-download",
    }),
    request: { params: userImportErrorFileIdParamSchema },
    responses: {
      200: {
        description: "Controlled download URL for the import error report",
        content: { "application/json": { schema: fileDownloadUrlResponseSchema } },
      },
      ...errorResponses(400, 401, 403, 404, 409),
    },
  });

  router.openapi(listUsersRoute, async (c) => {
    const query = c.req.valid("query");
    const actor = requireAuthzContext(c);
    const result = await service.list(query, actor);
    return c.json(result, 200);
  });

  // Binary streaming Excel export remains on a native Hono route (ADR-0002), registered before `/api/users/{id}`.
  router.use(
    "/api/users/export",
    ...runtime.protect({
      permission: PERMISSIONS.SYSTEM_USER_EXPORT,
      rateTier: "mutation",
      audit: "system:user:export",
    }),
  );
  router.get("/api/users/export", async (c) => {
    const parsed = userExportQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      const message = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "query"}: ${issue.message}`)
        .join("; ");
      throw DomainError.badRequest(`导出筛选参数非法：${message}`);
    }

    const filters = parsed.data;
    const actor = requireAuthzContext(c);
    const total = await service.countForExport(filters, actor);
    const fileName = buildUserExportFileName();
    const auditFilterSummary = {
      keyword: filters.keyword ?? null,
      hasPhoneFilter: Boolean(filters.phone),
      deptId: filters.deptId ?? null,
      status: filters.status ?? null,
      sortBy: filters.sortBy,
      sortOrder: filters.sortOrder,
    };

    if (total > runtime.syncExportMaxRows) {
      const job = await runtime.exportsModule.service.enqueueUserExport(
        {
          filters,
          fileName,
          estimatedRows: total,
        },
        actor,
      );

      recordAuditDiff({
        before: null,
        after: {
          mode: "async",
          exportJobId: job.id,
          estimatedRows: total,
          fileName,
          filters: auditFilterSummary,
        },
      });

      return c.json({ mode: "async" as const, job }, 202);
    }

    const dictTranslator = await loadExcelDictTranslatorFromDb(runtime.db, USER_EXPORT_DICT_CODES);
    const { stream } = createExcelPassThroughStream({
      sheetName: USER_EXPORT_SHEET_NAME,
      columns: USER_EXPORT_COLUMNS,
      batches: service.iterateExportBatches(filters, actor),
      dictTranslator,
    });

    recordAuditDiff({
      before: null,
      after: {
        mode: "sync",
        totalRows: total,
        fileName,
        filters: auditFilterSummary,
      },
    });

    const webStream = Readable.toWeb(stream) as ReadableStream<Uint8Array>;
    return c.newResponse(webStream, 200, {
      "Content-Type": XLSX_MIME_TYPE,
      "Content-Disposition": buildAttachmentContentDisposition(fileName),
      "Cache-Control": "no-store",
      "X-Export-Total-Rows": String(total),
    });
  });

  // Binary Excel import template download (native Hono route, registered before `/api/users/{id}`).
  router.use(
    "/api/users/import/template",
    ...runtime.protect({
      permission: PERMISSIONS.SYSTEM_USER_IMPORT,
      rateTier: "general",
    }),
  );
  router.get("/api/users/import/template", async (c) => {
    const actor = requireAuthzContext(c);
    const buffer = await importService.generateTemplate(actor);
    return c.newResponse(new Uint8Array(buffer), 200, {
      "Content-Type": XLSX_MIME_TYPE,
      "Content-Disposition": buildAttachmentContentDisposition(USER_IMPORT_TEMPLATE_FILE_NAME),
      "Cache-Control": "no-store",
    });
  });

  // Streaming multipart `.xlsx` User import (native Hono route, registered before `/api/users/{id}`).
  router.use(
    "/api/users/import",
    ...runtime.protect({
      permission: PERMISSIONS.SYSTEM_USER_IMPORT,
      rateTier: "mutation",
      audit: "system:user:import",
    }),
  );
  router.post("/api/users/import", async (c) => {
    const actor = requireAuthzContext(c);
    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      throw DomainError.badRequest("请以 multipart/form-data 格式上传 .xlsx 文件");
    }

    const uploaded = formData.get("file");
    if (!uploaded || typeof uploaded === "string") {
      throw DomainError.badRequest("请选择要导入的 .xlsx 文件（字段名：file）");
    }

    const arrayBuffer = await uploaded.arrayBuffer();
    const result = await importService.importUsersFromXlsx(
      {
        fileName: uploaded.name || "import.xlsx",
        mimeType: uploaded.type || "",
        buffer: Buffer.from(arrayBuffer),
      },
      actor,
    );

    if (!result.ok) {
      return c.json(
        {
          code: "IMPORT_VALIDATION_FAILED",
          message: `共解析 ${result.totalRows} 行，其中 ${result.failedRowCount} 行存在校验错误，未写入任何数据`,
          totalRows: result.totalRows,
          failedRowCount: result.failedRowCount,
          importedCount: 0,
          errorCount: result.errorCount,
          errors: result.errors,
          errorsTruncated: result.errorsTruncated,
          errorReportFileId: result.errorReportFileId,
          errorReportFileName: result.errorReportFileName,
        },
        422,
      );
    }

    return c.json(
      {
        totalRows: result.totalRows,
        importedCount: result.importedCount,
      },
      200,
    );
  });

  router.openapi(getImportErrorReportDownloadUrlRoute, async (c) => {
    const actor = requireAuthzContext(c);
    const { fileId } = c.req.valid("param");
    const result = await importService.createErrorReportDownloadUrl(fileId, actor);
    return c.json(result, 200);
  });

  router.openapi(getUserRoute, async (c) => {
    const { id } = c.req.valid("param");
    const actor = requireAuthzContext(c);
    const user = await service.getById(id, actor);
    return c.json(user, 200);
  });

  router.openapi(getUserPhoneRoute, async (c) => {
    const { id } = c.req.valid("param");
    const actor = requireAuthzContext(c);
    const revealed = await service.revealPhone(id, actor);
    recordAuditDiff({
      meta: {
        targetUserId: revealed.id,
        phoneMasked: revealed.phoneMasked,
      },
    });
    return c.json(revealed, 200);
  });

  router.openapi(createUserRoute, async (c) => {
    const body = c.req.valid("json");
    const actor = requireAuthzContext(c);
    const created = await service.create(body, actor);
    return c.json(created, 201);
  });

  router.openapi(updateUserRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const actor = requireAuthzContext(c);
    const updated = await service.update({ id, ...body }, actor);
    return c.json(updated, 200);
  });

  router.openapi(updateUserStatusRoute, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const actor = requireAuthzContext(c);
    const updated = await service.updateStatus({ id, ...body, headers: c.req.raw.headers }, actor);
    return c.json(updated, 200);
  });

  router.openapi(resetUserPasswordRoute, async (c) => {
    const { id } = c.req.valid("param");
    const { newPassword } = c.req.valid("json");
    const actor = requireAuthzContext(c);
    const result = await service.resetPassword(
      { id, newPassword, headers: c.req.raw.headers },
      actor,
    );
    return c.json(result, 200);
  });

  router.openapi(impersonateUserRoute, async (c) => {
    const { id } = c.req.valid("param");
    const authCtx = requireAuthContext(c);
    const actor = requireAuthzContext(c);
    const impersonated = await service.impersonate(
      {
        targetId: id,
        headers: c.req.raw.headers,
        currentImpersonatedBy: authCtx.impersonatedBy,
      },
      actor,
    );
    const sessionDto = toCurrentSessionDto(impersonated);
    recordAuditDiff({
      meta: {
        targetUserId: id,
        targetUsername: sessionDto.username,
        operatorUserId: authCtx.userId,
      },
    });
    for (const cookie of impersonated.setCookies) {
      c.header("Set-Cookie", cookie, { append: true });
    }
    return c.json(sessionDto, 200);
  });

  router.openapi(deleteUserRoute, async (c) => {
    const { id } = c.req.valid("param");
    const actor = requireAuthzContext(c);
    const result = await service.remove({ targetId: id, headers: c.req.raw.headers }, actor);
    return c.json(result, 200);
  });

  return router;
}
