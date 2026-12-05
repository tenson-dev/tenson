import { z } from "@hono/zod-openapi";

import { authzMeResponseSchema } from "../authz/schema";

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

export const meResponseSchema = currentSessionResponseSchema
  .extend({
    authz: authzMeResponseSchema,
  })
  .openapi("MeResponse");
