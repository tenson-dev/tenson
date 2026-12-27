import type { Database } from "@tenson/db";
import { type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { expect, it } from "vitest";

import { readScenes, saveScenes } from "../../../src/modules/agent/models/scenes";
import { modelScenes } from "../../../src/modules/agent/models/schema";

const cleared = {
  chat: null,
  memory: null,
  knowledge: null,
  evaluation: null,
  attachmentTranscriptionModelId: null,
};

it("reads independent Model Assignments without a chat assignment", () => {
  const modelId = crypto.randomUUID();
  expect(
    readScenes([
      {
        slot: "knowledgeEmbedding",
        modelId,
        api: null,
        reasoningEffort: null,
        fallbackModelIds: [],
        attemptTimeoutMs: null,
        samplePercent: null,
      },
    ]),
  ).toEqual({ ...cleared, knowledge: { embeddingModelId: modelId, rerankModelId: null } });
  expect(readScenes([])).toBeNull();
});

it("removes the last chat assignment without validating or inserting an empty selection", async () => {
  const prior = [
    {
      slot: "chat",
      modelId: crypto.randomUUID(),
      api: "responses",
      reasoningEffort: null,
      fallbackModelIds: [],
      attemptTimeoutMs: null,
      samplePercent: null,
    },
  ];
  const removed: unknown[] = [];
  const tx = {
    select: () => ({ from: () => ({ orderBy: () => ({ for: () => prior }) }) }),
    delete: () => ({
      where: (condition: SQL) => removed.push(...new PgDialect().sqlToQuery(condition).params),
    }),
  };
  const db = {
    transaction: (run: (transaction: typeof tx) => Promise<unknown>) => run(tx),
  } as unknown as Database;

  await expect(saveScenes(db, modelScenes.parse(cleared))).resolves.toEqual(cleared);
  expect(removed).toContain("chat");
});
