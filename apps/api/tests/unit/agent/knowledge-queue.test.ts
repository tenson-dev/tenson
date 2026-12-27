import type * as BullMQ from "bullmq";
import { expect, it, vi } from "vitest";

import { logger } from "../../../src/lib/infra/observability";
import { createKnowledgeIndex } from "../../../src/modules/agent/knowledge/indexing/worker";

const addBulk = vi.fn();
vi.mock("bullmq", async (importOriginal) => ({
  ...(await importOriginal<typeof BullMQ>()),
  Queue: class {
    addBulk = addBulk;
  },
}));

it("marks pending indexing attempts failed and surfaces a bounded queue error", async () => {
  using log = vi.spyOn(logger, "error").mockImplementation(() => {});
  addBulk.mockRejectedValueOnce(new Error("secret queue connection string"));
  const where = vi.fn();
  const set = vi.fn(() => ({ where }));
  const index = createKnowledgeIndex({
    redis: { options: {} },
    db: { update: () => ({ set }) },
  } as unknown as Parameters<typeof createKnowledgeIndex>[0]);

  await index.enqueue([]);
  expect(addBulk).not.toHaveBeenCalled();
  await expect(
    index.enqueue([{ id: 1, attempt: "attempt", apiKeyId: "secret key" }]),
  ).rejects.toThrow("Knowledge indexing queue unavailable");
  expect(set).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", error: "queue" }));
  expect(where).toHaveBeenCalledOnce();
  expect(log).toHaveBeenCalledWith(
    { scope: "agent:knowledge", taskCount: 1, category: "queue" },
    expect.any(String),
  );
  expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
});
