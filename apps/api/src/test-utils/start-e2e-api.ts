import { bootstrapProcessObservability } from "../lib/observability";

bootstrapProcessObservability("tanstack-admin-api");
const { startApiProcess } = await import("../lib/process-host");

// Browser contexts share a loopback address. Rate limiting itself is covered at the API seam.
await startApiProcess({ authRateLimit: { signInMax: 60 } });
