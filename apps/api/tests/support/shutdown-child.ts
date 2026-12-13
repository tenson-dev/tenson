import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

import { startApiProcess } from "../../src/lib/process-host";
import { createBuiltinJobHandlerRegistry, defineJobHandler } from "../../src/modules/jobs/registry";

const jobHandlerRegistry = createBuiltinJobHandlerRegistry();
jobHandlerRegistry.register(
  defineJobHandler({
    handlerKey: "test.slow-shutdown-job",
    name: "Graceful Shutdown Test Job",
    description: "Deterministic slow job verifying BullMQ worker drains before SIGTERM exit",
    payloadSchema: z.object({
      delayMs: z.number().int().min(50).max(10_000).default(700),
    }),
    defaultPayload: { delayMs: 700 },
    payloadHint: '{"delayMs": 700}',
    async execute(payload) {
      process.stdout.write(`__SHUTDOWN_TEST_JOB_STARTED__\n`);
      await delay(payload.delayMs);
      return { summary: "completed-during-shutdown" };
    },
  }),
);

await startApiProcess({
  jobHandlerRegistry,
  enableExports: false,
  logPrefix: "[shutdown-child]",
  onReady({ port }) {
    process.stdout.write(`__SHUTDOWN_TEST_READY__:${port}\n`);
  },
});
