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

export type CurrentSessionDto = z.infer<typeof currentSessionResponseSchema>;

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

export function toCurrentSessionDto(source: {
  user: {
    id: string;
    username?: string | null;
    name: string;
    email: string;
    deptId?: unknown;
  };
  session: {
    id: string;
    impersonatedBy?: string | null;
  };
}): CurrentSessionDto {
  return {
    userId: source.user.id,
    sessionId: source.session.id,
    username: source.user.username ?? null,
    name: source.user.name,
    email: source.user.email,
    deptId: typeof source.user.deptId === "number" ? source.user.deptId : null,
    impersonatedBy: source.session.impersonatedBy ?? null,
  };
}
