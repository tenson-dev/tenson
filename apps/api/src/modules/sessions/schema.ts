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
