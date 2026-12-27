import { createDb, type DbPool } from "@tenson/db";
import { expect, it, vi } from "vitest";

import { logger } from "../../../src/lib/infra/observability";
import { createScheduledJobService } from "../../../src/modules/jobs/service";

it("skips Job Logs with unknown or active locks and still recovers the next unlocked log", async () => {
  const err = new Error("Redis unavailable");
  const exists = vi
    .fn()
    .mockRejectedValueOnce(err)
    .mockResolvedValueOnce(1)
    .mockResolvedValueOnce(0);
  const startedAt = new Date(0).toISOString();
  const query = vi
    .fn()
    .mockResolvedValueOnce({ rows: [1, 2, 3].map((id) => [id, id + 10, startedAt, 1000]) })
    .mockResolvedValue({ rows: [[3]] });
  const service = createScheduledJobService({
    db: createDb({ query } as unknown as DbPool),
    redis: { exists },
  } as unknown as Parameters<typeof createScheduledJobService>[0]);
  const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
  try {
    expect(await service.recoverStaleJobLogs()).toEqual({ recoveredCount: 1 });
    expect(warn).toHaveBeenCalledWith(
      { scope: "jobs:recovery", jobId: 11, err },
      expect.any(String),
    );
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1]?.[1]).toContain(3);
  } finally {
    warn.mockRestore();
  }
});
