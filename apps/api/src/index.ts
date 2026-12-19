import { bootstrapProcessObservability } from "./lib/observability";

bootstrapProcessObservability("tenson-api");

await import("./server-main");
