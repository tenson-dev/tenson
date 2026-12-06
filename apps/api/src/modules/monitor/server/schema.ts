import { z } from "@hono/zod-openapi";

export const serverDiskItemSchema = z
  .object({
    mount: z.string(),
    fs: z.string(),
    type: z.string(),
    sizeBytes: z.number().nonnegative(),
    usedBytes: z.number().nonnegative(),
    availableBytes: z.number().nonnegative(),
    usagePercent: z.number().min(0).max(100),
  })
  .openapi("ServerDiskItem");

export const serverMonitorResponseSchema = z
  .object({
    collectedAt: z.string(),
    cached: z.boolean(),
    cacheTtlMs: z.number().int().positive(),
    host: z.object({
      hostname: z.string(),
      platform: z.string(),
      distro: z.string(),
      release: z.string(),
      arch: z.string(),
      uptimeSeconds: z.number().int().nonnegative(),
    }),
    cpu: z.object({
      manufacturer: z.string(),
      brand: z.string(),
      cores: z.number().int().positive(),
      physicalCores: z.number().int().positive(),
      speedGhz: z.number().nonnegative(),
      usagePercent: z.number().min(0).max(100),
      userPercent: z.number().min(0).max(100),
      systemPercent: z.number().min(0).max(100),
      loadAvg: z.tuple([z.number(), z.number(), z.number()]),
    }),
    memory: z.object({
      totalBytes: z.number().nonnegative(),
      usedBytes: z.number().nonnegative(),
      freeBytes: z.number().nonnegative(),
      availableBytes: z.number().nonnegative(),
      usagePercent: z.number().min(0).max(100),
    }),
    disks: z.array(serverDiskItemSchema),
    nodeProcess: z.object({
      version: z.string(),
      pid: z.number().int().positive(),
      uptimeSeconds: z.number().int().nonnegative(),
      rssBytes: z.number().nonnegative(),
      heapTotalBytes: z.number().nonnegative(),
      heapUsedBytes: z.number().nonnegative(),
      heapUsagePercent: z.number().min(0).max(100),
      externalBytes: z.number().nonnegative(),
      arrayBuffersBytes: z.number().nonnegative(),
    }),
  })
  .openapi("ServerMonitorResponse");

export type ServerMonitorResponseDto = z.infer<typeof serverMonitorResponseSchema>;
