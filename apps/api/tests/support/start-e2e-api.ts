import { Server } from "node:http";

import { bootstrapProcessObservability } from "../../src/lib/observability";

bootstrapProcessObservability("api");
const { startApiProcess } = await import("../../src/lib/process-host");

// Always inject the fake adapter so a local model assignment cannot send E2E chat to a provider.
const agent = (await import("./e2e-agent")).createE2EAgent();
const recording =
  process.env.E2E_ISOLATED_DATABASE === "true"
    ? await (await import("./e2e-transcription")).startE2ETranscription(process.env.DATABASE_URL!)
    : undefined;
if (recording) process.env.AI_MODEL_ALLOWED_HOSTS = recording.host;
const { server } = await startApiProcess({
  agentAdapter: {
    adapter: agent.adapter,
    evaluationSampleRate: 0,
    attachmentInputs: { image: "data", transcription: recording?.transcription },
    memoryModels: (await import("@tenson/agent/testing")).fakeMemoryModels,
  },
  // Browser fixtures share a loopback address and admin. Notice pagination and refreshes
  // exceed normal read and write limits, which API integration tests cover separately.
  rateLimit: {
    login: { windowMs: 60_000, max: 60 },
    general: { windowMs: 60_000, max: 600 },
    mutation: { windowMs: 60_000, max: 180 },
  },
});
if (server instanceof Server) server.on("request", agent.observeReplay);
