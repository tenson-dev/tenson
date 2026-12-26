import { setTimeout as delay } from "node:timers/promises";

import { fakeText, fakeMemoryModels } from "@tenson/agent/testing";
import { z } from "zod";

import { startApiProcess } from "../../src/lib/runtime/process-host";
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

const adapter = fakeText();
adapter.setResponses([
  async ({ request }) => {
    await new Promise<void>((resolve) =>
      request.request!.signal!.addEventListener("abort", () => resolve(), { once: true }),
    );
    process.stdout.write("__PROVIDER_ABORTED__\n");
    return { text: "cancelled" };
  },
]);

await startApiProcess({
  agentAdapter: { evaluationSampleRate: 0, adapter, memoryModels: fakeMemoryModels },
  jobHandlerRegistry,
  enableExports: false,
  logPrefix: "[shutdown-child]",
  onReady({ port }) {
    process.stdout.write(`__SHUTDOWN_TEST_READY__:${port}\n`);
  },
});
