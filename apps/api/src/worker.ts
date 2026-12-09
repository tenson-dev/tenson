import { bootstrapProcessObservability } from "./lib/observability";

bootstrapProcessObservability("tanstack-admin-worker");

await import("./worker-main");
