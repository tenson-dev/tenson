import { bootstrapProcessObservability } from "./lib/infra/observability";

bootstrapProcessObservability("api");

await import("./server-main");
