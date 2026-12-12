import { z } from "@hono/zod-openapi";

const isoDateQuerySchema = z.union([z.iso.datetime({ offset: true }), z.iso.date()]);

export const auditLogIdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const listAuditLogsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  keyword: z.string().trim().max(100).optional(),
  action: z.string().trim().max(120).optional(),
  userId: z.string().trim().max(128).optional(),
  statusCode: z.coerce.number().int().min(100).max(599).optional(),
  impersonatedOnly: z.enum(["true", "false"]).optional(),
  startAt: isoDateQuerySchema.optional(),
  endAt: isoDateQuerySchema.optional(),
  endBefore: z.iso.datetime({ offset: true }).optional(),
  sortBy: z.enum(["createdAt", "durationMs", "statusCode"]).default("createdAt"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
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
    impersonatedBy: z.string().nullable(),
    impersonatedByName: z.string().nullable(),
    impersonatedByUsername: z.string().nullable(),
    sessionId: z.string().nullable(),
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
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  keyword: z.string().trim().max(100).optional(),
  status: z.enum(["success", "failure"]).optional(),
  startAt: isoDateQuerySchema.optional(),
  endAt: isoDateQuerySchema.optional(),
  endBefore: z.iso.datetime({ offset: true }).optional(),
  sortBy: z.enum(["createdAt", "status"]).default("createdAt"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
});

export const loginLogItemSchema = z
  .object({
    id: z.number().int(),
    username: z.string(),
    userId: z.string().nullable(),
    userName: z.string().nullable(),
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

export type AuditLogItemDto = z.infer<typeof auditLogItemSchema>;
export type AuditLogDetailDto = z.infer<typeof auditLogDetailSchema>;
export type LoginLogItemDto = z.infer<typeof loginLogItemSchema>;
