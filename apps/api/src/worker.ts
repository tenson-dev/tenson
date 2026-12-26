import { bootstrapProcessObservability } from "./lib/infra/observability";

bootstrapProcessObservability("worker");

await import("./worker-main");
