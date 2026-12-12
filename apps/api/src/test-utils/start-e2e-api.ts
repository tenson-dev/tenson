import { bootstrapProcessObservability } from "../lib/observability";

bootstrapProcessObservability("tanstack-admin-api");
const { startApiProcess } = await import("../lib/process-host");

// Browser contexts share a loopback address and use the same admin to set up and
// remove fixtures. The notice pagination cases alone exceed 60 writes in a minute.
// API integration tests cover rate limiting with their own thresholds.
await startApiProcess({
  rateLimit: {
    login: { windowMs: 60_000, max: 60 },
    mutation: { windowMs: 60_000, max: 180 },
  },
});
