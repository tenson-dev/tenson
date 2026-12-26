import { z } from "@hono/zod-openapi";

import { paginationQueryFields, sortOrderSchema } from "../../lib/http/list-query";

const isoDateQuerySchema = z.union([z.iso.datetime({ offset: true }), z.iso.date()]);

const logPageFields = {
  ...paginationQueryFields(),
  keyword: z.string().trim().max(100).optional(),
};

const logTimeFields = {
  startAt: isoDateQuerySchema.optional(),
  endAt: isoDateQuerySchema.optional(),
  endBefore: z.iso.datetime({ offset: true }).optional(),
};

export const auditLogIdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const loginLogIdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

const actorType = z.enum(["user", "agent"]);
export const listAuditLogsQuerySchema = z.object({
  actorType: actorType.optional(),
  interruptId: z.string().trim().min(1).max(512).optional(),
  ...logPageFields,
  action: z.string().trim().max(120).optional(),
  userId: z.string().trim().max(128).optional(),
  statusCode: z.coerce.number().int().min(100).max(599).optional(),
  impersonatedOnly: z.enum(["true", "false"]).optional(),
  ...logTimeFields,
  sortBy: z.enum(["createdAt", "durationMs", "statusCode"]).default("createdAt"),
  sortOrder: sortOrderSchema.default("desc"),
});

export const auditLogPayloadSchema = z
  .object({
    request: z.unknown().optional(),
    before: z.unknown().optional(),
    after: z.unknown().optional(),
    meta: z.record(z.string(), z.unknown()).optional(),
  })
  .openapi("AuditLogPayload");

export const auditLogItemSchema = z
  .object({
    id: z.number().int(),
    userId: z.string().nullable(),
    userName: z.string().nullable(),
    username: z.string().nullable(),
    userArchived: z.boolean(),
    actorType,
    interruptId: z.string().nullable(),
    impersonatedBy: z.string().nullable(),
    impersonatedByName: z.string().nullable(),
    impersonatedByUsername: z.string().nullable(),
    impersonatedByArchived: z.boolean(),
    sessionId: z.string().nullable(),
    apiKeyId: z.string().nullable(),
    action: z.string(),
    method: z.string(),
    path: z.string(),
    durationMs: z.number().int(),
    statusCode: z.number().int(),
    ip: z.string().nullable(),
    hasDiff: z.boolean(),
    createdAt: z.string(),
  })
  .openapi("AuditLogItem");

export const auditLogDetailSchema = auditLogItemSchema
  .extend({
    payload: auditLogPayloadSchema.nullable(),
  })
  .openapi("AuditLogDetail");

export const listAuditLogsResponseSchema = z
  .object({
    items: z.array(auditLogItemSchema),
    total: z.number().int().nonnegative(),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
  })
  .openapi("ListAuditLogsResponse");

export const listLoginLogsQuerySchema = z.object({
  ...logPageFields,
  status: z.enum(["success", "failure"]).optional(),
  ...logTimeFields,
  sortBy: z.enum(["createdAt", "status"]).default("createdAt"),
  sortOrder: sortOrderSchema.default("desc"),
});

export const loginLogItemSchema = z
  .object({
    id: z.number().int(),
    username: z.string(),
    userId: z.string().nullable(),
    userName: z.string().nullable(),
    userArchived: z.boolean(),
    status: z.enum(["success", "failure"]),
    failReason: z.string().nullable(),
    ip: z.string().nullable(),
    userAgent: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("LoginLogItem");

export const listLoginLogsResponseSchema = z
  .object({
    items: z.array(loginLogItemSchema),
    total: z.number().int().nonnegative(),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
  })
  .openapi("ListLoginLogsResponse");

export const auditLogExportQuerySchema = listAuditLogsQuerySchema
  .omit({ page: true, pageSize: true })
  .openapi("AuditLogExportQuery");

export const loginLogExportQuerySchema = listLoginLogsQuerySchema
  .omit({ page: true, pageSize: true })
  .openapi("LoginLogExportQuery");

export type AuditLogItemDto = z.infer<typeof auditLogItemSchema>;
export type AuditLogDetailDto = z.infer<typeof auditLogDetailSchema>;
export type LoginLogItemDto = z.infer<typeof loginLogItemSchema>;
