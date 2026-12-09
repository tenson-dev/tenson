import { bootstrapProcessObservability } from "./lib/observability";

bootstrapProcessObservability("tanstack-admin-api");

await import("./server-main");
