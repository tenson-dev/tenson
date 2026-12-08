import { bootstrapProcessObservability } from "./lib/process-bootstrap";

bootstrapProcessObservability("tanstack-admin-api");

await import("./server-main");
