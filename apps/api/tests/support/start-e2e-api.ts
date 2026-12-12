import { bootstrapProcessObservability } from "../../src/lib/observability";

bootstrapProcessObservability("tanstack-admin-api");
const { startApiProcess } = await import("../../src/lib/process-host");

// Browser contexts share a loopback address and the same admin. Notice pagination
// fixtures and their event-driven refreshes exceed both write and read limits.
// API integration tests cover rate limiting with their own thresholds.
await startApiProcess({
  rateLimit: {
    login: { windowMs: 60_000, max: 60 },
    general: { windowMs: 60_000, max: 600 },
    mutation: { windowMs: 60_000, max: 180 },
  },
});
