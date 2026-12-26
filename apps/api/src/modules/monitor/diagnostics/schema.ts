import { z } from "@hono/zod-openapi";
import { schema } from "@tenson/db";
import { FILE_BIZ_TYPE_VALUES, FILE_STATUS_VALUES } from "@tenson/shared";
import { mfaPolicySetting } from "@tenson/shared/settings";

import { paginationQueryFields } from "../../../lib/http/list-query";
import { queueListSchema } from "../queues/schema";

const count = z.number().int().nonnegative();
const timestamp = z.iso.datetime();
const category = z.object({ count, bytes: count });
const totals = z
  .object({
    managed: category,
    grace_period: category,
    orphan: category,
    retained: category,
    unmanaged: category,
  })
  .openapi("StorageInspectionTotals");

export const orphanSampleSchema = z
  .array(z.object({ key: z.string(), sizeBytes: count, lastModified: timestamp }))
  .max(1000);
export const inspectionParams = z.object({ id: z.uuid() });
export const historyQuery = z.object(paginationQueryFields());
const overview = z.object({
  status: z.enum(schema.sysStorageInspections.status.enumValues),
  startedAt: timestamp.nullable(),
  finishedAt: timestamp.nullable(),
  summary: totals.nullable(),
  truncated: z.boolean(),
  pendingCleanup: count.nullable(),
  quarantined: count.nullable(),
  createdAt: timestamp,
});
export const inspectionSchema = overview
  .extend({
    id: z.uuid(),
    triggeredBy: z.string().nullable(),
    errorMessage: z.string().nullable(),
    updatedAt: timestamp,
  })
  .openapi("StorageInspection");
export const detailSchema = inspectionSchema
  .extend({ orphanSample: orphanSampleSchema })
  .openapi("StorageInspectionDetail");
export const historySchema = z.object({
  items: z.array(inspectionSchema),
  total: count,
  page: count,
  pageSize: count,
});

const probe = z.object({
  status: z.enum(["ok", "error", "not_configured"]),
  latencyMs: count.nullable(),
});
export const diagnosticHealthSchema = z
  .object({ db: probe, redis: probe, s3: probe, clamav: probe })
  .openapi("DiagnosticHealth");
const queue = queueListSchema.shape.items.element;
export const snapshotSchema = z
  .object({
    meta: z.object({
      schemaVersion: z.literal(1),
      generatedAt: timestamp,
      appVersion: z.string(),
      nodeVersion: z.string(),
      platform: z.string(),
      environment: z.enum(["development", "test", "production"]),
    }),
    health: diagnosticHealthSchema,
    nodes: z.array(
      z.object({
        role: z.enum(["api", "worker"]),
        status: z.enum(["running", "draining"]),
        uptimeSeconds: count,
        cpuUsagePercent: z.number(),
        memoryUsagePercent: z.number(),
      }),
    ),
    queues: z.array(z.object({ name: queue.shape.name, counts: queue.shape.counts })),
    webhooks: z.object({
      subscriptions: count,
      enabled: count,
      deliveries24h: count,
      deadLetterCount24h: count,
      degraded: count,
      unhealthy: count,
    }),
    storage: z.object({
      files: z.array(
        z.object({
          status: z.enum(FILE_STATUS_VALUES),
          bizType: z.enum(FILE_BIZ_TYPE_VALUES),
          count,
        }),
      ),
      latestInspection: overview.nullable(),
    }),
    database: z.object({
      migrations: z.object({ count, latest: count.nullable() }),
      pool: z.object({ totalCount: count, idleCount: count, waitingCount: count, max: count }),
    }),
    settings: z.object({
      enableEmbeddedWorkers: z.boolean(),
      coldArchiveEnabled: z.boolean(),
      mfaPolicy: mfaPolicySetting.schema,
      webhookAlerts: z.object({
        windowMinutes: count,
        failureRateThreshold: count,
        minDeliveries: count,
        cooldownMinutes: count,
      }),
    }),
  })
  .openapi("DiagnosticSnapshot");
