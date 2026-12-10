import { z } from "@hono/zod-openapi";

export const currentSessionResponseSchema = z
  .object({
    userId: z.string(),
    sessionId: z.string(),
    username: z.string().nullable(),
    name: z.string(),
    email: z.string(),
    deptId: z.number().int().nullable(),
    impersonatedBy: z.string().nullable(),
  })
  .openapi("CurrentSessionResponse");

export const ownActiveSessionSchema = z
  .object({
    id: z.string(),
    isCurrent: z.boolean(),
    ipAddress: z.string().nullable(),
    userAgent: z.string().nullable(),
    browser: z.string().nullable(),
    operatingSystem: z.string().nullable(),
    createdAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
  })
  .openapi("OwnActiveSession");

export const sessionRevocationResponseSchema = z
  .object({ revokedCount: z.number().int().nonnegative() })
  .openapi("OwnSessionRevocationResponse");
