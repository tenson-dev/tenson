import { z } from "@hono/zod-openapi";

export const dependencyCheckSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().int().min(0),
});

export const livenessResponseSchema = z.object({ status: z.literal("ok") });

export const healthResponseSchema = z
  .object({
    status: z.enum(["ok", "degraded", "draining"]),
    timestamp: z.iso.datetime(),
    checks: z.object({
      database: dependencyCheckSchema,
      redis: dependencyCheckSchema,
      objectStorage: dependencyCheckSchema,
    }),
  })
  .openapi("HealthResponse");

export type HealthResponse = z.infer<typeof healthResponseSchema>;
