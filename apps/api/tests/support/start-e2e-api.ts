import { Server } from "node:http";

import { bootstrapProcessObservability } from "../../src/lib/observability";

// Never send browser fixtures to a real provider, even with a developer's .env present.
const enabled = process.env.AI_ENABLED === "true";
process.env.AI_ENABLED = String(enabled);
process.env.AI_EVAL_SAMPLE_RATE = "0";
bootstrapProcessObservability("api");
const { startApiProcess } = await import("../../src/lib/process-host");

// Browser contexts share a loopback address and the same admin. Notice pagination
// fixtures and their event-driven refreshes exceed both write and read limits.
// API integration tests cover rate limiting with their own thresholds.
const agent = enabled ? (await import("./e2e-agent")).createE2EAgent() : undefined;
const recording =
  enabled && process.env.E2E_ISOLATED_DATABASE === "true"
    ? await (await import("./e2e-transcription")).startE2ETranscription(process.env.DATABASE_URL!)
    : undefined;
if (recording) process.env.AI_MODEL_ALLOWED_HOSTS = recording.host;
const { server } = await startApiProcess({
  agentAdapter: agent && {
    adapter: agent.adapter,
    attachmentInputs: { image: "data", transcription: recording?.transcription },
    memoryModels: (await import("@workspace/agent/testing")).fakeMemoryModels,
  },
  rateLimit: {
    login: { windowMs: 60_000, max: 60 },
    general: { windowMs: 60_000, max: 600 },
    mutation: { windowMs: 60_000, max: 180 },
  },
});
if (agent && server instanceof Server) server.on("request", agent.observeReplay);
