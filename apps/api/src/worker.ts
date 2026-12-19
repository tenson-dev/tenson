import { bootstrapProcessObservability } from "./lib/observability";

bootstrapProcessObservability("tenson-worker");

await import("./worker-main");
