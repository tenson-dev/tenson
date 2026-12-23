import { bootstrapProcessObservability } from "./lib/observability";

bootstrapProcessObservability("worker");

await import("./worker-main");
