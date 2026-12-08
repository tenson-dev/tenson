import { bootstrapProcessObservability } from "./lib/process-bootstrap";

bootstrapProcessObservability("tanstack-admin-worker");

await import("./worker-main");
