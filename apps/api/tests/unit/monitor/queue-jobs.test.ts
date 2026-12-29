import { EventEmitter } from "node:events";

import { REDACTED_VALUE } from "@tenson/shared";
import type * as BullMQ from "bullmq";
import { ErrorCode } from "bullmq";
import { Redis } from "ioredis";
import { afterEach, describe, expect, it, vi } from "vitest";

import { QUEUE_NAMES } from "../../../src/lib/infra/bullmq";
import { runWithAuditContext } from "../../../src/middlewares/audit";
import { createQueueMonitorService } from "../../../src/modules/monitor/queues/service";

const jobs = Array.from({ length: 205 }, (_, index) => ({
  name: "mail-alert",
  id: String(index),
  timestamp: Date.parse("2026-10-10T00:00:00.000Z") + index,
  attemptsMade: 1,
  failedReason: "timeout token=private " + "x".repeat(1024),
  stacktrace: ["Error: password=hidden\n" + "y".repeat(2048)],
  data: { kind: "job-alert", message: { text: "private body" } },
  retry: vi.fn(async () => undefined),
}));

vi.mock("bullmq", async (importOriginal) => ({
  ...(await importOriginal<typeof BullMQ>()),
  Queue: class extends EventEmitter {
    paused = false;
    constructor(readonly name: string) {
      super();
    }
    toKey(key: string) {
      return this.name + ":" + key;
    }
    async getJobCounts() {
      return { waiting: 3, active: 1, delayed: 2, failed: jobs.length, completed: 4 };
    }
    async isPaused() {
      return this.paused;
    }
    async pause() {
      this.paused = true;
    }
    async resume() {
      this.paused = false;
    }
    async getJobCountByTypes() {
      return jobs.length;
    }
    async getJobs(_status: string, start: number, end: number) {
      return jobs.slice(start, end + 1);
    }
    async getJob(id: string) {
      return jobs.find((job) => job.id === id);
    }
    async close() {}
  },
}));

describe("Queue job inspection and retry", () => {
  const redis = new Redis({ lazyConnect: true });
  const service = createQueueMonitorService(redis);
  afterEach(async () => {
    await service.close();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("lists queues without registered producers and separates queue pause from native counts", async () => {
    vi.spyOn(redis, "llen").mockResolvedValue(0);
    const { diff } = await runWithAuditContext(() => service.setPaused("mail", true));
    const { items } = await service.list();
    expect(items.map((item) => item.name)).toEqual(Object.values(QUEUE_NAMES));
    expect(items.find((item) => item.name === "mail")).toMatchObject({
      paused: true,
      counts: { waiting: 3, active: 1, delayed: 2, failed: 205, paused: 0, completed: 4 },
    });
    expect(diff).toMatchObject({ meta: { queueName: "mail" }, after: { paused: true } });
    await service.setPaused("mail", false);
    expect((await service.list()).items.every((item) => !item.paused)).toBe(true);
  });

  it("paginates after filtering and never matches credentials or discloses raw errors or mail", async () => {
    const query = {
      status: "failed",
      page: 2,
      pageSize: 1,
      jobName: "ALERT",
      createdFrom: "2026-10-10T00:00:00.101Z",
      createdTo: "2026-10-10T00:00:00.103Z",
    } as const;
    const result = await service.listJobs("mail", query);
    expect(result).toMatchObject({
      total: 3,
      items: [{ jobId: "102", safeSummary: { kind: "job-alert" } }],
    });
    expect(JSON.stringify(result)).not.toMatch(/private|hidden|"data"/);
    expect(result.items[0]!.stacktrace[0]).toContain(REDACTED_VALUE);
    expect(result.items[0]!.stacktrace[0]!.length).toBeLessThanOrEqual(1024);
    expect(result.items[0]!.failedReason!.length).toBeLessThanOrEqual(512);
    expect(await service.listJobs("mail", { ...query, errorKeyword: "private" })).toMatchObject({
      total: 0,
    });
  });

  it("caps a filtered retry at 200 and audits the outcome without copying the filter", async () => {
    const { result, diff } = await runWithAuditContext(() =>
      service.retryBatch("mail", {
        filters: { errorKeyword: "TIMEOUT", createdFrom: "2026-10-10T00:00:00.002Z" },
      }),
    );
    expect(result).toEqual({ retried: 200, skipped: 0, failed: 0, truncated: true });
    expect(jobs.filter((job) => job.retry.mock.calls.length > 0).map((job) => job.id)).toEqual(
      Array.from({ length: 200 }, (_, i) => String(i + 2)),
    );
    expect(diff?.meta).toMatchObject({ queueName: "mail", retried: 200, truncated: true });
    expect(JSON.stringify(diff)).not.toContain("TIMEOUT");
  });

  it("distinguishes missing and no longer failed jobs from Redis failures", async () => {
    jobs[1]!.retry.mockRejectedValueOnce(
      Object.assign(new Error(), { code: ErrorCode.JobNotInState }),
    );
    jobs[2]!.retry.mockRejectedValueOnce(new Error("Redis unavailable"));
    expect(await service.retryBatch("mail", { jobIds: ["0", "1", "2", "absent"] })).toEqual({
      retried: 1,
      skipped: 2,
      failed: 1,
      truncated: false,
    });
    expect(jobs[0]!.retry).toHaveBeenCalledWith("failed");
    await expect(service.retry("mail", "absent")).rejects.toMatchObject({ status: 404 });
  });

  it("bounds filtered queue scans to maxFilteredScanJobs", async () => {
    const bounded = createQueueMonitorService(redis, { maxFilteredScanJobs: 50 });
    try {
      const result = await bounded.listJobs("mail", {
        status: "failed",
        page: 1,
        pageSize: 20,
        jobName: "ALERT",
      });
      expect(result.total).toBe(50);
      expect(result.items).toHaveLength(20);
    } finally {
      await bounded.close();
    }
  });
});
