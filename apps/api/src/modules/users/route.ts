import { Readable } from "node:stream";

import { createRoute } from "@hono/zod-openapi";
import {
  DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES,
  ERROR_CODES,
  EXPORT_BIZ_TYPES,
  PERMISSIONS,
} from "@workspace/shared";
import { bodyLimit } from "hono/body-limit";

import { DomainError, jsonHttpError } from "../../lib/errors";
import { createApiTranslator, getRequestPreferences } from "../../lib/i18n";
import {
  errorResponses,
  appendSetCookies,
  createOpenAPIApp,
  jsonResponse,
  requiredJsonBody,
  resolveRequestClientIp,
} from "../../lib/openapi";
import type { ApiRuntime } from "../../lib/runtime";
import { recordAuditDiff } from "../../middlewares/audit";
import { requireAuthContext, requireAuthzContext } from "../../middlewares/auth";
import { XLSX_MIME_TYPE } from "../excel";
import { currentSessionResponseSchema, toCurrentSessionDto } from "../sessions/schema";
import { buildAttachmentContentDisposition } from "../storage";
import { fileDownloadUrlResponseSchema } from "../storage/schema";
import { createUserCreation } from "./creation";
import { createUserImportService } from "./import";
import {
  batchUserStatusBodySchema,
  batchUserStatusResponseSchema,
  createUserBodySchema,
  deleteUserResponseSchema,
  resetUserPasswordBodySchema,
  resetUserPasswordResponseSchema,
  updateUserBodySchema,
  updateUserStatusBodySchema,
  userIdParamSchema,
  userImportErrorFileIdParamSchema,
  userItemSchema,
  userListQuerySchema,
  userListResponseSchema,
  userPhoneRevealResponseSchema,
} from "./schema";
import { createUserService } from "./service";

const listUsersRoute = createRoute({
  method: "get",
  path: "/api/users",
  tags: ["Users"],
  summary: "Paginated User list filtered by Department subtree and five-level Data Scope",
  request: { query: userListQuerySchema },
  responses: {
    200: jsonResponse("Paginated Users", userListResponseSchema),
    ...errorResponses(401, 403),
  },
});

const getUserRoute = createRoute({
  method: "get",
  path: "/api/users/{id}",
  tags: ["Users"],
  summary: "Get User detail within caller's Data Scope",
  request: { params: userIdParamSchema },
  responses: {
    200: jsonResponse("User detail", userItemSchema),
    ...errorResponses(401, 403, 404),
  },
});

const getUserPhoneRoute = createRoute({
  method: "get",
  path: "/api/users/{id}/phone",
  tags: ["Users"],
  summary: "Reveal decrypted plaintext phone for a User within Data Scope (audited)",
  request: { params: userIdParamSchema },
  responses: {
    200: jsonResponse("Decrypted User phone", userPhoneRevealResponseSchema),
    ...errorResponses(401, 403, 404),
  },
});

const createUserRoute = createRoute({
  method: "post",
  path: "/api/users",
  tags: ["Users"],
  summary: "Create a User assigned to a required Department and Roles",
  request: {
    body: requiredJsonBody(createUserBodySchema),
  },
  responses: {
    201: jsonResponse("Created User", userItemSchema),
    ...errorResponses(400, 401, 403, 409),
  },
});

const updateUserRoute = createRoute({
  method: "patch",
  path: "/api/users/{id}",
  tags: ["Users"],
  summary:
    "Update User profile, transfer Department, or reassign Roles with immediate authz refresh",
  request: {
    params: userIdParamSchema,
    body: requiredJsonBody(updateUserBodySchema),
  },
  responses: {
    200: jsonResponse("Updated User", userItemSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const updateUserStatusRoute = createRoute({
  method: "post",
  path: "/api/users/{id}/status",
  tags: ["Users"],
  summary: "Enable or disable (ban) a User with zero-delay Session revocation",
  request: {
    params: userIdParamSchema,
    body: requiredJsonBody(updateUserStatusBodySchema),
  },
  responses: {
    200: jsonResponse("Updated User status", userItemSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const batchUserStatusRoute = createRoute({
  method: "post",
  path: "/api/users/status",
  tags: ["Users"],
  summary: "Atomically enable or disable selected Users and revoke disabled Users' Sessions",
  request: { body: requiredJsonBody(batchUserStatusBodySchema) },
  responses: {
    200: jsonResponse("Number of Users whose status changed", batchUserStatusResponseSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const resetUserPasswordRoute = createRoute({
  method: "post",
  path: "/api/users/{id}/reset-password",
  tags: ["Users"],
  summary: "Reset a User's password and revoke their Sessions",
  request: {
    params: userIdParamSchema,
    body: requiredJsonBody(resetUserPasswordBodySchema),
  },
  responses: {
    200: jsonResponse("Password reset succeeded", resetUserPasswordResponseSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const impersonateUserRoute = createRoute({
  method: "post",
  path: "/api/users/{id}/impersonate",
  tags: ["Users"],
  summary: "Start an audited Impersonation Session as the target User",
  request: { params: userIdParamSchema },
  responses: {
    200: jsonResponse("Impersonation Session started", currentSessionResponseSchema),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

const deleteUserRoute = createRoute({
  method: "delete",
  path: "/api/users/{id}",
  tags: ["Users"],
  summary: "Delete a User within caller's Data Scope and immediately revoke Sessions",
  request: { params: userIdParamSchema },
  responses: {
    200: jsonResponse("Deleted User", deleteUserResponseSchema),
    ...errorResponses(400, 401, 403, 404),
  },
});

const getImportErrorReportDownloadUrlRoute = createRoute({
  method: "get",
  path: "/api/users/import/error-reports/{fileId}/download-url",
  tags: ["Users"],
  summary: "Issue a short-lived controlled presigned GET URL for an owned User import error report",
  request: { params: userImportErrorFileIdParamSchema },
  responses: {
    200: jsonResponse(
      "Controlled download URL for the import error report",
      fileDownloadUrlResponseSchema,
    ),
    ...errorResponses(400, 401, 403, 404, 409),
  },
});

export const usersRouteContracts = [
  listUsersRoute,
  getImportErrorReportDownloadUrlRoute,
  getUserRoute,
  getUserPhoneRoute,
  createUserRoute,
  updateUserRoute,
  updateUserStatusRoute,
  batchUserStatusRoute,
  resetUserPasswordRoute,
  impersonateUserRoute,
  deleteUserRoute,
];

export function createUsersRoute(runtime: ApiRuntime) {
  const router = createOpenAPIApp();
  const createUsers = createUserCreation(runtime.authzService, runtime.fieldCryptoKeyRing);
  const service = createUserService(
    runtime.db,
    runtime.authzService,
    runtime.sessionGovernance,
    runtime.fieldCryptoKeyRing,
    runtime.settings,
    createUsers,
  );
  const importService = createUserImportService({
    db: runtime.db,
    createUsers,
    fileStorage: runtime.fileStorage,
    settings: runtime.settings,
  });

  router.openapi(
    {
      ...listUsersRoute,
      middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_USER_LIST }),
    },
    async (c) => {
      const query = c.req.valid("query");
      const actor = requireAuthzContext(c);
      const result = await service.list(query, actor);
      return c.json(result, 200);
    },
  );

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
    const actor = requireAuthzContext(c);
    const result = await runtime.exportsModule.service.executeExport(
      EXPORT_BIZ_TYPES.USERS,
      c.req.query(),
      actor,
      getRequestPreferences(c),
    );

    if (result.mode === "async") {
      return c.json({ mode: "async" as const, job: result.job }, 202);
    }

    const webStream = Readable.toWeb(result.stream) as ReadableStream<Uint8Array>;
    return c.newResponse(webStream, 200, {
      "Content-Type": XLSX_MIME_TYPE,
      "Content-Disposition": buildAttachmentContentDisposition(result.fileName),
      "Cache-Control": "no-store",
      "X-Export-Total-Rows": String(result.totalRows),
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
    const { buffer, fileName } = await importService.generateTemplate(
      actor,
      getRequestPreferences(c).locale,
    );
    return c.newResponse(new Uint8Array(buffer), 200, {
      "Content-Type": XLSX_MIME_TYPE,
      "Content-Disposition": buildAttachmentContentDisposition(fileName),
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
    bodyLimit({
      maxSize: DEFAULT_MAX_IMPORT_FILE_SIZE_BYTES + 1024 * 1024,
      onError: (c) =>
        jsonHttpError(c, 413, ERROR_CODES.VALIDATION_ERROR, "errors.importBodyTooLarge"),
    }),
  );
  router.post("/api/users/import", async (c) => {
    const actor = requireAuthzContext(c);
    let formData: FormData;
    try {
      formData = await c.req.formData();
    } catch {
      throw DomainError.badRequest("errors.importMultipartRequired");
    }

    const uploaded = formData.get("file");
    if (!uploaded || typeof uploaded === "string") {
      throw DomainError.badRequest("errors.importFileRequired");
    }

    const arrayBuffer = await uploaded.arrayBuffer();
    const preferences = getRequestPreferences(c);
    const result = await importService.importUsersFromXlsx(
      {
        fileName: uploaded.name || "import.xlsx",
        mimeType: uploaded.type || "",
        buffer: Buffer.from(arrayBuffer),
      },
      actor,
      preferences,
    );

    if (!result.ok) {
      const translate = createApiTranslator(preferences.locale);
      return c.json(
        {
          code: "IMPORT_VALIDATION_FAILED",
          message: translate("excel.importValidationSummary", {
            totalRows: result.totalRows,
            failedRowCount: result.failedRowCount,
          }),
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

  router.openapi(
    {
      ...getImportErrorReportDownloadUrlRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_USER_IMPORT,
        rateTier: "general",
        audit: "system:user:import-error-download",
      }),
    },
    async (c) => {
      const actor = requireAuthzContext(c);
      const { fileId } = c.req.valid("param");
      const result = await importService.createErrorReportDownloadUrl(fileId, actor);
      return c.json(result, 200);
    },
  );

  router.openapi(
    { ...getUserRoute, middleware: runtime.protect({ permission: PERMISSIONS.SYSTEM_USER_LIST }) },
    async (c) => {
      const { id } = c.req.valid("param");
      const actor = requireAuthzContext(c);
      const user = await service.getById(id, actor);
      return c.json(user, 200);
    },
  );

  router.openapi(
    {
      ...getUserPhoneRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_USER_VIEW_PHONE,
        rateTier: "sensitive",
        audit: "system:user:view-phone",
      }),
    },
    async (c) => {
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
    },
  );

  router.openapi(
    {
      ...createUserRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_USER_CREATE,
        audit: "system:user:create",
      }),
    },
    async (c) => {
      const body = c.req.valid("json");
      const actor = requireAuthzContext(c);
      const created = await service.create(body, actor);
      return c.json(created, 201);
    },
  );

  router.openapi(
    {
      ...updateUserRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_USER_UPDATE,
        audit: "system:user:update",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const body = c.req.valid("json");
      const actor = requireAuthzContext(c);
      const updated = await service.update({ id, ...body }, actor);
      return c.json(updated, 200);
    },
  );

  const statusMiddleware = runtime.protect({
    permission: PERMISSIONS.SYSTEM_USER_UPDATE,
    audit: "system:user:status",
  });
  router.openapi({ ...batchUserStatusRoute, middleware: statusMiddleware }, async (c) => {
    const result = await service.batchUpdateStatus(c.req.valid("json"), requireAuthzContext(c));
    return c.json(result, 200);
  });

  router.openapi({ ...updateUserStatusRoute, middleware: statusMiddleware }, async (c) => {
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    const actor = requireAuthzContext(c);
    const updated = await service.updateStatus({ id, ...body }, actor);
    return c.json(updated, 200);
  });

  router.openapi(
    {
      ...resetUserPasswordRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_USER_RESET_PASSWORD,
        rateTier: "sensitive",
        audit: "system:user:reset-password",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const { newPassword } = c.req.valid("json");
      const actor = requireAuthzContext(c);
      const result = await service.resetPassword({ id, newPassword }, actor);
      return c.json(result, 200);
    },
  );

  router.openapi(
    {
      ...impersonateUserRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_USER_IMPERSONATE,
        rateTier: "sensitive",
        audit: "system:user:impersonate",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const authCtx = requireAuthContext(c);
      const actor = requireAuthzContext(c);
      const impersonated = await service.impersonate(
        {
          targetId: id,
          actorSession: authCtx,
          ipAddress: resolveRequestClientIp(c),
          userAgent: c.req.header("user-agent") ?? null,
        },
        actor,
      );
      const sessionDto = toCurrentSessionDto(impersonated);
      appendSetCookies(c, impersonated.setCookies);
      return c.json(sessionDto, 200);
    },
  );

  router.openapi(
    {
      ...deleteUserRoute,
      middleware: runtime.protect({
        permission: PERMISSIONS.SYSTEM_USER_DELETE,
        audit: "system:user:delete",
      }),
    },
    async (c) => {
      const { id } = c.req.valid("param");
      const actor = requireAuthzContext(c);
      const result = await service.remove({ targetId: id }, actor);
      return c.json(result, 200);
    },
  );

  return router;
}
