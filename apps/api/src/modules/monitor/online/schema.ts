import { z } from "@hono/zod-openapi";

export const onlineSessionListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  keyword: z.string().trim().max(100).optional(),
  deptId: z.coerce.number().int().positive().optional(),
  impersonatedOnly: z.enum(["true", "false"]).optional(),
  sortBy: z.enum(["createdAt", "expiresAt", "updatedAt"]).default("createdAt"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
});

export const sessionIdParamSchema = z.object({
  sessionId: z.string().trim().min(1).max(128),
});

export const onlineUserIdParamSchema = z.object({
  userId: z.string().trim().min(1).max(128),
});

export const onlineSessionItemSchema = z
  .object({
    sessionId: z.string(),
    userId: z.string(),
    username: z.string().nullable(),
    name: z.string(),
    email: z.string(),
    deptId: z.number().int().nullable(),
    deptName: z.string().nullable(),
    ipAddress: z.string().nullable(),
    userAgent: z.string().nullable(),
    impersonatedBy: z.string().nullable(),
    impersonatedByUsername: z.string().nullable(),
    impersonatedByName: z.string().nullable(),
    isSuperAdmin: z.boolean(),
    isCurrentSession: z.boolean(),
    createdAt: z.string(),
    updatedAt: z.string(),
    expiresAt: z.string(),
  })
  .openapi("OnlineSessionItem");

export const onlineSessionListResponseSchema = z
  .object({
    items: z.array(onlineSessionItemSchema),
    total: z.number().int().nonnegative(),
    page: z.number().int().positive(),
    pageSize: z.number().int().positive(),
  })
  .openapi("OnlineSessionListResponse");

export const revokeOnlineSessionResponseSchema = z
  .object({
    revoked: z.literal(true),
    sessionId: z.string(),
    userId: z.string(),
  })
  .openapi("RevokeOnlineSessionResponse");

export const revokeOnlineUserSessionsResponseSchema = z
  .object({
    revoked: z.literal(true),
    userId: z.string(),
    revokedCount: z.number().int().nonnegative(),
  })
  .openapi("RevokeOnlineUserSessionsResponse");

export type OnlineSessionItemDto = z.infer<typeof onlineSessionItemSchema>;
