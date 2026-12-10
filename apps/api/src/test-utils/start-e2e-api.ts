import { bootstrapProcessObservability } from "../lib/observability";

bootstrapProcessObservability("tanstack-admin-api");
const { startApiProcess } = await import("../lib/process-host");

// Browser contexts share a loopback address. Rate limiting itself is covered at the API seam.
await startApiProcess({ rateLimit: { login: { windowMs: 60_000, max: 60 } } });
