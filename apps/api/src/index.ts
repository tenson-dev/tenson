import { bootstrapProcessObservability } from "./lib/observability";

bootstrapProcessObservability("api");

await import("./server-main");
