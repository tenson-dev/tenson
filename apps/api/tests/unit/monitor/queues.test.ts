import { Redis } from "ioredis";
import { describe, expect, it } from "vitest";

import { QUEUE_NAMES } from "../../../src/lib/infra/bullmq";
import { QUEUE_OPERATIONS_CATALOG as catalog } from "../../../src/modules/monitor/queues/catalog";
import { retryQueueJobsSchema } from "../../../src/modules/monitor/queues/schema";
import { createQueueMonitorService } from "../../../src/modules/monitor/queues/service";

describe("Queue operations catalog", () => {
  it("accounts for every queue once and reserves database recovery for its owning module", () => {
    expect(Object.keys(catalog).sort()).toEqual(Object.values(QUEUE_NAMES).sort());
    const managed = new Set([
      "webhook-deliveries",
      "notification-deliveries",
      "export-jobs",
      "import-jobs",
      "file-scans",
      "storage-inspections",
      "attachment-probes",
      "attachment-transcriptions",
      "knowledge-index",
      "agent-approvals",
      "agent-eval-dataset-runs",
      "agent-evaluation",
    ]);
    for (const [name, policy] of Object.entries(catalog)) {
      expect(policy.managementMode, name).toBe(managed.has(name) ? "db_managed" : "redis_retained");
      expect(policy.allowRetryFailed, name).toBe(!managed.has(name));
    }
    expect(catalog["webhook-deliveries"].relatedRoute).toBe("/system/webhooks");
    expect(catalog["storage-inspections"].relatedRoute).toBe("/monitor/diagnostics");
    expect(catalog["scheduled-jobs"].relatedRoute).toBe("/monitor/jobs");
  });

  it("projects only queue-specific scalar metadata", () => {
    const payload = {
      jobName: "Nightly",
      deliveryId: "d-1",
      sessionId: "private-session",
      ipAddress: "192.0.2.1",
      payload: { password: "secret" },
      message: { text: "private alert" },
      text: "private chat",
    };
    expect(catalog["agent-approvals"].safeSummaryExtractor(payload)).toEqual({});
    expect(catalog["agent-audit"].safeSummaryExtractor(payload)).toEqual({});
    expect(catalog["agent-evaluation"].safeSummaryExtractor(payload)).toEqual({});
    expect(catalog.mail.safeSummaryExtractor(payload)).toEqual({});
    expect(catalog["scheduled-jobs"].safeSummaryExtractor(payload)).toEqual({ jobName: "Nightly" });
    expect(catalog["webhook-deliveries"].safeSummaryExtractor(payload)).toEqual({
      deliveryId: "d-1",
    });
    expect(catalog["file-scans"].safeSummaryExtractor({ fileId: payload })).toEqual({});
    expect(
      catalog["export-jobs"].safeSummaryExtractor({
        bizType: "users",
        exportJobId: 1,
        data: payload,
      }),
    ).toEqual({ bizType: "users", exportJobId: 1 });
  });
});

describe("Failed job retries", () => {
  it("accepts a maximum of 200 explicit IDs or an explicit filter selection", () => {
    const jobIds = Array.from({ length: 200 }, (_, i) => String(i + 1));
    expect(retryQueueJobsSchema.safeParse({ jobIds }).success).toBe(true);
    expect(retryQueueJobsSchema.safeParse({ jobIds: [...jobIds, "201"] }).success).toBe(false);
    expect(retryQueueJobsSchema.safeParse({ filters: { jobName: "audit" } }).success).toBe(true);
    for (const body of [
      {},
      { jobIds: [] },
      { jobIds, filters: {} },
      { filters: { unknown: "x" } },
    ]) {
      expect(retryQueueJobsSchema.safeParse(body).success).toBe(false);
    }
  });

  it("refuses both retry paths before accessing Redis for database-managed queues", async () => {
    const redis = new Redis({ lazyConnect: true });
    const service = createQueueMonitorService(redis);
    try {
      for (const queue of [
        "file-scans",
        "storage-inspections",
        "webhook-deliveries",
        "notification-deliveries",
        "agent-approvals",
        "import-jobs",
        "export-jobs",
      ] as const) {
        const error = { messageKey: "errors.queueRetryDenied" };
        await expect(service.retry(queue, "1")).rejects.toMatchObject(error);
        await expect(service.retryBatch(queue, { filters: {} })).rejects.toMatchObject(error);
      }
      expect(redis.status).toBe("wait");
    } finally {
      await service.close();
      redis.disconnect();
    }
  });
});
